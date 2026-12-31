import { randomBytes } from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { keepAwakeMode } from "../../src/services/keepAwakeMode";
import type { HostMessage, SDKMessage, WebviewMessage } from "../../src/chat/protocol";
import type { ChatManager } from "./ChatManager";
import type { ChatSession } from "./ChatSession";
import { parseLocalCommand } from "../../src/chat/localCommands";
import { shellCommand } from "../../src/chat/conversationText";
import { earlierCursor } from "./compaction";
import { rewind } from "./history";
import { runLocalCommand } from "./localCommands";
import { pathSuggestions } from "./shell";
import { panelAction } from "./panels";
import { commentsPrompt, fileDiff, listChanges } from "./review";
import { SideQuestion } from "./sideQuestion";
import { agentMessages, taskOutput } from "./tasks";
import { shellTaskOutput } from "./usage";
import { affectsCodeColors, editorCodeColors } from "./editorTheme";

function showTurnUsage(): boolean {
  return vscode.workspace.getConfiguration("argus.chat").get<boolean>("showTurnUsage", true);
}

export class ChatPanel implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly root: vscode.Uri;
  private sessionDisposables = new Map<string, vscode.Disposable>();
  private readonly asides = new Map<string, SideQuestion>();
  private ready = false;
  private markReady!: () => void;
  public readonly whenReady = new Promise<void>((resolve) => (this.markReady = resolve));
  private readonly onDisposeEmitter = new vscode.EventEmitter<void>();
  public readonly onDidDispose = this.onDisposeEmitter.event;
  private readonly focusEmitter = new vscode.EventEmitter<void>();
  public readonly onDidFocus = this.focusEmitter.event;

  constructor(
    private readonly manager: ChatManager,
    extensionUri: vscode.Uri,
    public view: "single" | "grid",
    private ids: string[],
    column?: vscode.ViewColumn,
    private group?: string,
    existing?: vscode.WebviewPanel
  ) {
    this.root = vscode.Uri.joinPath(extensionUri, "out", "chat");
    const options = this.options();
    if (existing) {
      this.panel = existing;
      this.panel.webview.options = options;
      this.panel.title = this.title();
    } else {
      this.panel = vscode.window.createWebviewPanel(view === "grid" ? "argusChatGrid" : "argusChat", this.title(), column ?? vscode.ViewColumn.Active, options);
    }
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, "media", "icon.png");
    this.panel.webview.html = this.html();
    this.subscriptions.push(
      this.panel.webview.onDidReceiveMessage((message: WebviewMessage) => void this.handle(message)),
      this.panel.onDidDispose(() => this.dispose()),
      this.panel.onDidChangeViewState((event) => event.webviewPanel.active && this.focusEmitter.fire()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("argus.keepAwake")) this.post({ type: "keepAwake", mode: keepAwakeMode() });
        if (event.affectsConfiguration("argus.chat.showTurnUsage")) this.post({ type: "turnUsage", show: showTurnUsage() });
        if (affectsCodeColors(event)) this.post({ type: "codeColors", colors: editorCodeColors() });
      }),
      vscode.window.onDidChangeActiveColorTheme(() => this.post({ type: "codeColors", colors: editorCodeColors() }))
    );
    this.watchSessions();
  }

  public get sessionIds(): readonly string[] {
    return this.ids;
  }

  public reveal(): void {
    this.panel.reveal();
  }

  public get active(): boolean {
    return this.panel.active;
  }

  public get tabTitle(): string {
    return this.panel.title;
  }

  // A tab that became a grid in place keeps "argusChat".
  public get viewType(): string {
    return this.panel.viewType;
  }

  public get groupId(): string | undefined {
    return this.group;
  }

  // A single chat tab becomes the grid in place when an agent joins, and back again when one chat is left.
  public setView(view: "single" | "grid", ids: string[], groupId?: string): Promise<void> {
    this.view = view;
    return this.setSessions(ids, groupId);
  }

  // Only newly shown chats get their history; resending the rest re-renders every tile.
  public setSessions(ids: string[], groupId?: string): Promise<void> {
    const added = ids.filter((id) => !this.ids.includes(id));
    this.ids = [...this.ids.filter((id) => ids.includes(id)), ...added];
    this.group = groupId;
    this.panel.title = this.title();
    this.watchSessions();
    return this.ready ? this.sendAll(added) : this.whenReady;
  }

  // `clear` also tells a chat whose project was deleted that it has no overview any more.
  public postOverview(sessionId: string, clear = false): void {
    const overview = this.manager.overview(sessionId);
    if (overview || clear) {
      this.post({ type: "overview", sessionId, overview });
    }
  }

  public post(message: HostMessage): void {
    if (this.ready) {
      void this.panel.webview.postMessage(message);
    }
  }

  public refreshTitle(): void {
    this.panel.title = this.title();
  }

  public dispose(): void {
    this.subscriptions.forEach((item) => item.dispose());
    this.sessionDisposables.forEach((item) => item.dispose());
    this.sessionDisposables.clear();
    this.asides.forEach((item) => item.dispose());
    this.panel.dispose();
    this.onDisposeEmitter.fire();
    this.onDisposeEmitter.dispose();
    this.focusEmitter.dispose();
  }

  private title(): string {
    const full = this.fullTitle();
    return full.length > 40 ? `${full.slice(0, 39).trimEnd()}…` : full;
  }

  private fullTitle(): string {
    if (this.view === "grid") {
      const group = this.manager.groups().find((entry) => entry.id === this.group);
      return group?.title || `Chats (${this.ids.length})`;
    }
    const meta = this.manager.session(this.ids[0])?.meta;
    return meta?.title || "New chat";
  }

  private watchSessions(): void {
    for (const [id, disposable] of this.sessionDisposables) {
      if (!this.ids.includes(id)) {
        disposable.dispose();
        this.sessionDisposables.delete(id);
      }
    }
    for (const [id, aside] of this.asides) {
      if (!this.ids.includes(id)) {
        aside.dispose();
        this.asides.delete(id);
      }
    }
    for (const id of this.ids) {
      const session = this.manager.session(id);
      if (session && !this.sessionDisposables.has(id)) {
        this.sessionDisposables.set(
          id,
          session.onMessage((message) => {
            this.post(message);
            if (message.type === "meta") {
              this.refreshTitle();
            }
          })
        );
      }
    }
  }

  public sendLayout(): void {
    this.post({ type: "layout", view: this.view, sessionIds: this.ids, groupId: this.group });
  }

  private async sendAll(ids: readonly string[] = this.ids): Promise<void> {
    this.sendLayout();
    this.post({ type: "groups", groups: this.manager.groups() });
    this.post({ type: "keepAwake", mode: keepAwakeMode() });
    this.post({ type: "turnUsage", show: showTurnUsage() });
    this.post({ type: "codeColors", colors: editorCodeColors() });
    this.post({ type: "rail", sessions: this.manager.rail() });
    for (const id of ids) {
      const session = this.manager.session(id);
      if (!session) {
        continue;
      }
      this.post({ type: "meta", meta: session.meta });
      const card = this.manager.card(id);
      if (card) {
        this.post({ type: "card", card });
      }
      this.postOverview(id);
      const messages = await session.history();
      this.post({ type: "history", sessionId: id, messages, earlier: earlierCursor(messages) });
      for (const request of session.pendingRequests()) {
        this.post({ type: "permission", sessionId: id, request });
      }
      this.post({ type: "threadPrompts", sessionId: id, prompts: session.threadPrompts() });
      this.post({ type: "queue", sessionId: id, items: session.queued() });
      this.post({ type: "shells", sessionId: id, runs: session.shell.items() });
      this.post({ type: "shellHistory", sessionId: id, commands: this.manager.shellHistory(session.meta.cwd) });
    }
  }

  private showsThreadPrompt(threadId: string): boolean {
    return this.ids.some((id) => this.manager.session(id)?.threadPrompts().some((prompt) => prompt.threadId === threadId));
  }

  private async handle(message: WebviewMessage): Promise<void> {
    if (message.type === "ready") {
      this.ready = true;
      await this.sendAll();
      this.markReady();
      return;
    }
    if (message.type === "openUrl") {
      await vscode.env.openExternal(vscode.Uri.parse(message.url));
      return;
    }
    if (message.type === "extension") {
      await this.manager.extensions.receive(message.id, message.message, (reply) => this.post({ type: "extension", id: message.id, message: reply }));
      return;
    }
    if (message.type === "search") {
      this.post({ type: "searchResults", query: message.query, results: await this.manager.search.search(message.query) });
      return;
    }
    if (message.type === "searchOpen") {
      await this.manager.search.open(message.source, message.id);
      return;
    }
    if (message.type === "copy") {
      await vscode.env.clipboard.writeText(message.text);
      return;
    }
    if (message.type === "newChat") {
      await this.manager.open();
      return;
    }
    if (message.type === "addAgent") {
      await this.manager.addAgent(message.sessionId);
      return;
    }
    if (message.type === "chooseKeepAwake") {
      await vscode.commands.executeCommand("argus.keepAwake.choose");
      return;
    }
    if (message.type === "openGroup") {
      this.manager.openGroup(message.sessionId);
      return;
    }
    if (message.type === "openSession") {
      await this.manager.open(message.sessionId);
      return;
    }
    if (message.type === "threadArchived") {
      await this.manager.setThreadArchived(message.threadId, message.archived);
      return;
    }
    if (message.type === "projectAction") {
      await this.manager.projectAction(message.action);
      return;
    }
    if (message.type === "showBeside") {
      // Only a conversation in its own tab has room beside it; in a grid the thread opens in its own tab.
      if (this.view === "single" && message.sessionId === this.ids[0]) {
        await this.manager.showBeside(this, message.threadId);
      } else if (message.threadId) {
        await this.manager.open(message.threadId);
      }
      return;
    }
    if (message.type === "grid") {
      this.manager.gridAction(message.action, message.sessionId, this);
      return;
    }
    if (message.type === "rename") {
      await this.manager.rename(message.sessionId);
      return;
    }
    if (message.type === "archive") {
      await this.manager.archive(message.sessionId);
      return;
    }
    if (message.type === "openWorktree") {
      await this.manager.openWorktree(message.sessionId, message.folder);
      return;
    }
    if (message.type === "deleteWorktree") {
      await this.manager.deleteWorktree(message.sessionId, message.folder);
      return;
    }
    if ((message.type === "permission" || message.type === "setPermissionMode") && !this.manager.session(message.sessionId) && this.showsThreadPrompt(message.sessionId)) {
      if (message.type === "permission") {
        this.manager.callThread(message.sessionId, "respond", message.id, message.decision);
      } else {
        this.manager.callThread(message.sessionId, "setPermissionMode", message.mode);
      }
      return;
    }
    const session = this.manager.session(message.sessionId);
    if (!session) {
      return;
    }
    const cwd = session.meta.cwd;
    try {
      switch (message.type) {
        case "send": {
          const local = !message.images?.length ? parseLocalCommand(message.text) : undefined;
          const command = !message.images?.length ? shellCommand(message.text) : undefined;
          if (command) {
            session.shell.run(command);
            this.manager.addShellHistory(cwd, command);
            this.post({ type: "shellHistory", sessionId: session.sessionId, commands: this.manager.shellHistory(cwd) });
          } else if (local) {
            await runLocalCommand(this.manager, session, local.name, local.args);
          } else {
            session.send(message.text, message.images);
          }
          return;
        }
        case "interrupt":
          await session.interrupt();
          return;
        case "shell":
          session.shell.act(message.id, message.action);
          return;
        case "pathSuggestions":
          this.post({ type: "fileSuggestions", sessionId: session.sessionId, query: message.query, files: await pathSuggestions(cwd, message.query) });
          return;
        case "setModel":
          await session.setModel(message.model);
          this.manager.remember(session.sessionId, { model: message.model });
          return;
        case "setEffort":
          await session.setEffort(message.effort);
          this.manager.remember(session.sessionId, { effort: message.effort });
          return;
        case "setTextOnly":
          this.manager.remember(session.sessionId, { textOnly: message.value });
          return;
        case "setPermissionMode":
          await session.setPermissionMode(message.mode);
          this.manager.remember(session.sessionId, { permissionMode: message.mode });
          return;
        case "permission":
          session.respond(message.id, message.decision);
          return;
        case "fileSuggestions":
          this.post({ type: "fileSuggestions", sessionId: session.sessionId, query: message.query, files: await this.manager.findFiles(cwd, message.query) });
          return;
        case "openFile": {
          const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.resolve(this.manager.worktreePath(session.sessionId, message.worktree) ?? cwd, message.path)));
          const line = Math.max(0, (message.line ?? 1) - 1);
          await vscode.window.showTextDocument(document, { preview: true, selection: new vscode.Range(line, 0, line, 0) });
          return;
        }
        case "changes": {
          const worktree = this.manager.worktreePath(session.sessionId, message.worktree);
          this.post({ type: "changes", sessionId: session.sessionId, scope: message.scope, ...(await listChanges(session, message.scope, message.files, message.prUrl, worktree)), prUrl: message.prUrl, worktree });
          return;
        }
        case "fileDiff": {
          const worktree = this.manager.worktreePath(session.sessionId, message.worktree);
          this.post({ type: "fileDiff", sessionId: session.sessionId, scope: message.scope, prUrl: message.prUrl, worktree, diff: await fileDiff(session, message.scope, message.path, message.files, message.prUrl, worktree) });
          return;
        }
        case "sendComments":
          session.send(commentsPrompt(message.comments, session.meta.cwd));
          return;
        case "earlier": {
          const reply = { type: "earlier" as const, sessionId: session.sessionId, before: message.before };
          await session.earlierHistory(message.before).then(
            (result) => this.post({ ...reply, messages: result.messages as SDKMessage[], earlier: result.earlier }),
            (error) => this.post({ ...reply, messages: [], error: error instanceof Error ? error.message : String(error) })
          );
          return;
        }
        case "taskOutput":
          this.post({ type: "taskOutput", sessionId: session.sessionId, taskId: message.taskId, output: (await shellTaskOutput(session, message.taskId)) ?? (await taskOutput(session, message.taskId)) });
          return;
        case "agentMessages":
          this.post({ type: "agentMessages", sessionId: session.sessionId, taskId: message.taskId, messages: await agentMessages(session, message.taskId) });
          return;
        case "usage": {
          const usage = session.planUsage();
          if (usage !== undefined) {
            this.post({ type: "usage", sessionId: session.sessionId, usage });
          }
          return;
        }
        case "stopTask":
          await session.stopTask(message.taskId);
          return;
        case "queue":
          session.queueAction(message.id, message.action, message.text);
          return;
        case "rewind":
          await rewind(session, message);
          return;
        case "fork":
          await this.manager.forkAgent(session.sessionId, message.messageId, message.before === true, message.draft);
          return;
        case "aside":
          this.aside(session).ask(message.askId, message.text, session.meta.model);
          return;
        case "asideClose":
          this.asides.get(session.sessionId)?.dispose();
          this.asides.delete(session.sessionId);
          return;
        case "panelAction":
          await panelAction(session, message.kind, message.action, message.payload);
          return;
        case "pluginAction":
          await this.manager.pluginAction(session.sessionId, message.key, message.itemId, message.value);
          return;
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`Argus chat: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private aside(session: ChatSession): SideQuestion {
    let aside = this.asides.get(session.sessionId);
    if (!aside) {
      aside = new SideQuestion({ sessionId: session.sessionId, cwd: session.meta.cwd, ...this.manager.sideQuestionDefaults(session.meta.cwd), additionalDirectories: session.additionalDirectories, emit: (message) => this.post(message) });
      this.asides.set(session.sessionId, aside);
    }
    return aside;
  }

  // A plugin's chat extension was added or removed: load the page again, which re-sends everything on "ready".
  public reload(): void {
    this.ready = false;
    this.panel.webview.options = this.options();
    this.panel.webview.html = this.html();
  }

  private options(): vscode.WebviewOptions & vscode.WebviewPanelOptions {
    const extensions = this.manager.extensions.list();
    const folders = extensions.flatMap((extension) => [extension.script, extension.style]).flatMap((uri) => (uri ? [vscode.Uri.file(path.dirname(uri.fsPath))] : []));
    return { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [this.root, ...folders] };
  }

  private html(): string {
    const webview = this.panel.webview;
    const nonce = randomBytes(16).toString("base64");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.root, "webview.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.root, "webview.css"));
    const extensions = this.manager.extensions.list();
    const media = this.manager.extensions.media();
    const styles = extensions.flatMap((extension) => (extension.style ? [`<link rel="stylesheet" href="${webview.asWebviewUri(extension.style)}">`] : []));
    const scripts = extensions.map((extension) => `<script nonce="${nonce}" src="${webview.asWebviewUri(extension.script)}"></script>`);
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource};${media.length ? ` media-src ${media.join(" ")};` : ""} script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${style}">
  ${styles.join("\n  ")}
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${script}"></script>
  ${scripts.join("\n  ")}
</body>
</html>`;
  }
}
