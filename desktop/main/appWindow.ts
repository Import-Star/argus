// One Argus Desktop window: its BrowserWindow, its own extension host (a utility process scoped to the window's
// folder), its workspace state, saved layout, settings view and log files. The app-wide pieces (globalState, user
// settings, secrets, the fan-out between windows, recent folders) come in through AppServices.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { URI } from "vscode-uri";
import { app, BrowserWindow, clipboard, dialog, Notification, screen, shell, utilityProcess } from "electron";
import type { UtilityProcess } from "electron";
import { Bridge } from "../exthost/bridge.ts";
import { chordMatches, terminalKeepsKey } from "../shared/keybinding.ts";
import type { Contributes } from "../shared/menus.ts";
import type { Keybinding } from "../shared/keybinding.ts";
import type { Theme } from "../shared/theme.ts";
import { folderKey, rewriteArgusUri } from "../shared/argusUri.ts";
import { openDialogOptions, saveDialogOptions } from "../shared/dialogs.ts";
import { parseExclude } from "../shared/explorer.ts";
import { folderLabel, windowTitleFor } from "../shared/folders.ts";
import type { RecentEntry } from "../shared/folders.ts";
import { layoutFileName } from "../shared/layout.ts";
import { addRecentFile, parseRecentFiles } from "../shared/recentList.ts";
import { editWorkspaceFolders, formatWorkspaceFile, isWorkspaceFile, parseWorkspaceFile, splitMissing, WORKSPACE_EXTENSION, workspaceKey, workspaceName } from "../shared/workspaceFile.ts";
import type { WorkspaceFolderEntry } from "../shared/workspaceFile.ts";
import { writeFileAtomic } from "./atomicWrite.ts";
import { HostHub } from "./hostHub.ts";
import { StateFile, writeJsonAtomic } from "./jsonFile.ts";
import { ExplorerService } from "./explorer.ts";
import { FileIndex, INDEX_CAP } from "./fileIndex.ts";
import { LayoutStore } from "./layoutStore.ts";
import { LogFiles } from "./logFiles.ts";
import { notificationFor, shouldNotify } from "./notifications.ts";
import { fitBounds, BoundsStore } from "./recentFolders.ts";
import type { RecentFolders } from "./recentFolders.ts";
import { SecretStore } from "./secretStore.ts";
import { SettingsStore } from "./settingsStore.ts";
import { TerminalManager } from "./terminals.ts";
import { attentionCount } from "./tray.ts";
import type { PanelEntry } from "./webviewProtocol.ts";

const EXPLORER_STATE_KEY = "argus.desktop.explorer";
const TERMINAL_PANEL_STATE_KEY = "argus.desktop.terminalPanel";
const SIDEBAR_STATE_KEY = "argus.desktop.sidebar";
export const SHELL_CHANNEL = "argus:shell";
const FORWARDED_FROM_SHELL = new Set(["shell.ready", "webview.loaded", "webview.message", "webview.viewState", "webview.state", "webview.closed", "statusbar.click", "tree.event", "quickinput.event", "progress.cancel", "command.run", "editor.change", "editor.selection", "editor.visible", "editor.viewState", "editor.saveRequest", "editor.closeRequest", "terminal.viewState", "terminal.closeRequest"]);
const FORWARDED_TO_SHELL = new Set([
  "shell.action", "webview.create", "webview.html", "webview.options", "webview.title", "webview.icon", "webview.postMessage", "webview.reveal", "webview.dispose",
  "log.append", "log.replace", "log.show", "statusbar.set", "statusbar.dispose",
  "tree.register", "tree.props", "tree.refresh", "tree.reveal", "tree.reply", "tree.dispose",
  "quickinput.show", "quickinput.update", "quickinput.hide", "progress.start", "progress.report", "progress.end",
  "editor.open", "editor.reset", "editor.edit", "editor.saved", "editor.dirty", "editor.select", "editor.focus", "editor.close",
  "terminal.open", "terminal.focus", "terminal.close",
  "context.set", "commands.changed", "exthost.activated", "exthost.failed"
]);

// The key is the same whichever way the folder was named (drive letter case, trailing separator).
export const workspaceKeyOf = (folder: string | undefined) => workspaceKey(folder);

// Where the untitled workspaces (a window that got a second folder before it was saved) live.
export const untitledWorkspaceDir = (userData: string) => path.join(userData, "Workspaces");

export interface AppServices {
  // The product name (desktop/electron-builder.yml), for window titles.
  productName: string;
  userData: string;
  extensionRoot: string;
  contributes: Contributes;
  keybindings: Keybinding[];
  closeToTray(): boolean;
  hub: HostHub;
  globalState: StateFile;
  secrets: SecretStore;
  bounds: BoundsStore;
  recent: RecentFolders;
  userSettingsFile: string;
  theme(): Theme;
  themeChanged(preview?: string): void;
  isQuitting(): boolean;
  visibleCount(): number;
  // Another window (or this one, if the folder is already open) for vscode.openFolder.
  openFolder(folder: string): void;
  // A folder the user picked in this window (the start screen, the folder menu, a dialog): focuses the window that has
  // it, reuses `from` when it has no folder, otherwise asks (or follows argus.desktop.openFolderIn).
  openFrom(from: AppWindow, folder: string, options: { newWindow?: boolean }): Promise<void>;
  // Close Folder: this window becomes one with no folder.
  closeFolder(from: AppWindow): Promise<void>;
  // Another window that is on this .code-workspace file (a file is only ever open in one window).
  windowForWorkspace(file: string, except: AppWindow): AppWindow | undefined;
  // The recent list changed: every window's page shows the new one.
  recentChanged(): void;
  panel(id: string): PanelEntry | undefined;
  statusChanged(): void;
  // The BrowserWindow exists: route its page's messages here (before it loads, so nothing is missed).
  attach(window: AppWindow): void;
  closed(window: AppWindow): void;
  platform: string;
}

export interface AppWindowOptions {
  id: string;
  folder?: string;
  // Open on this .code-workspace file instead of a folder. `untitled`: it is one of the app's own (not saved yet).
  workspaceFile?: string;
  untitled?: boolean;
  // An extra window with no folder (File > New Window): its own state and layout, numbered from 1.
  blank?: number;
  // Offset a window with no saved position from this one.
  cascadeFrom?: BrowserWindow;
  // Open exactly where this window is (a window that replaces it).
  replaces?: BrowserWindow;
}

export class AppWindow {
  readonly id: string;
  private editorUris = new Map<string, string>();
  private pageReadyAt = 0;
  readonly panels = new Map<string, PanelEntry>();
  readonly statusItems = new Map<string, { text: string; visible: boolean }>();
  window!: BrowserWindow;
  private readonly services: AppServices;
  private host: UtilityProcess | undefined;
  private bridge: Bridge | undefined;
  private hostState: { kind: "activated" | "failed"; error?: string } | undefined;
  private knownCommands: string[] = [];
  private shellReadyCount = 0;
  private readyListeners: Array<() => void> = [];
  private pendingLinks: string[] = [];
  private nextShellRequest = 1;
  private readonly shellRequests = new Map<number, (value: unknown) => void>();
  private logs!: LogFiles;
  private settings!: SettingsStore;
  private watchers: fs.FSWatcher[] = [];
  private settingsTimer: NodeJS.Timeout | undefined;
  private boundsTimer: NodeJS.Timeout | undefined;
  private removeFromHub: (() => void) | undefined;
  // The files Go to File searches (built on demand, cached) and the ones opened lately (workspace state).
  private readonly fileIndex = new FileIndex(() => this.folders);
  // The Explorer's listings, watchers and file operations (desktop/main/explorer.ts).
  private readonly explorer = new ExplorerService({
    folders: () => this.folders,
    exclude: () => parseExclude(this.flatSettings()["argus.desktop.explorer.exclude"]),
    send: (name, params) => {
      if (name === "explorer.changed") {
        this.fileIndex.invalidate();
      }
      this.shellEvent(name, params);
    },
    confirmTrash: async (file, isDir) => {
      const trash = process.platform === "win32" ? "Recycle Bin" : "Trash";
      const options: Electron.MessageBoxOptions = {
        type: "warning",
        buttons: [`Move to ${trash}`, "Cancel"],
        defaultId: 0,
        cancelId: 1,
        message: `Are you sure you want to delete "${path.basename(file)}"${isDir ? " and its contents" : ""}?`,
        detail: `It is moved to the ${trash}.`
      };
      const result = this.isAlive() ? await dialog.showMessageBox(this.window, options) : await dialog.showMessageBox(options);
      return result.response === 0;
    },
    trash: (file) => shell.trashItem(file),
    reveal: (file) => shell.showItemInFolder(file),
    copy: (text) => clipboard.writeText(text),
    openFile: (file) => this.runCommand("argus.desktop.openInEditor", [file]),
    renamed: (from, to) => this.runCommand("argus.desktop.fileRenamed", [from, to]),
    pauseEditorWatchers: async (file) => {
      await Promise.race([this.bridge?.call("editors.pauseWatchers", { path: file }).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))]);
    },
    resumeEditorWatchers: () => void this.bridge?.call("editors.resumeWatchers").catch(() => {}),
    openTerminal: (dir) => this.runCommand("argus.desktop.newTerminal", [dir])
  });
  private shutdownPromise: Promise<void> | undefined;
  private closeConfirmed = false;
  private askingUnsaved: Promise<boolean> | undefined;
  private askingUntitled: Promise<boolean> | undefined;
  private activated = false;
  private terminals: TerminalManager | undefined;
  // A terminal in the window page has the keyboard focus (the shell program gets most keys then).
  private terminalFocused = false;
  // The window is being replaced by another (Open Folder in this window): it closes without hiding to the tray.
  private replaced = false;

  constructor(services: AppServices, options: AppWindowOptions) {
    this.services = services;
    this.id = options.id;
    this.blank = options.blank;
    this.cascadeFrom = options.cascadeFrom;
    this.replaces = options.replaces;
    if (options.workspaceFile) {
      const file = path.resolve(options.workspaceFile);
      const parsed = readWorkspaceFile(file);
      if (parsed) {
        this.codeWorkspace = file;
        this.untitled = Boolean(options.untitled);
        this.entries = parsed.folders;
      } else {
        this.startNotes.push(`${file} is not a workspace file that can be read; opening without a folder.`);
      }
    } else if (options.folder) {
      if (fs.existsSync(options.folder)) {
        this.entries = [{ path: options.folder, raw: options.folder }];
      } else {
        this.startNotes.push(`${options.folder} does not exist; opening without a folder.`);
      }
    }
    this.syncFolders();
    this._key = this.blank ? createHash("sha256").update(`blank:${this.blank}`).digest("hex").slice(0, 16) : this.codeWorkspace ? workspaceKey(this.codeWorkspace) : workspaceKeyOf(this.folder);
  }
  private blank: number | undefined;
  private _key: string;
  // The folders of the window, in order, as the workspace (or the one folder) lists them; the ones that exist are `folders`.
  private entries: WorkspaceFolderEntry[] = [];
  private startNotes: string[] = [];
  private layoutStore!: LayoutStore;
  private workspaceState!: StateFile;
  // The .code-workspace file the window is on (none: one folder, or none). `untitled`: the app's own file, not saved yet.
  codeWorkspace: string | undefined;
  untitled = false;
  folders: string[] = [];
  // The user answered "Don't Save" about the untitled workspace.
  private untitledDiscarded = false;
  private get storeName(): string {
    return this.blank ? `blank-${this.blank}` : this.folders.length || this.codeWorkspace ? this._key : "no-folder";
  }
  private readonly cascadeFrom: BrowserWindow | undefined;
  private readonly replaces: BrowserWindow | undefined;

  // Where the window's layout, workspace state, bounds and window slot are filed.
  get key(): string {
    return this._key;
  }

  // The first folder: where terminals start and the Open File dialog opens. Undefined with no folder.
  get folder(): string | undefined {
    return this.folders[0];
  }

  // What the window is "of" for finding an open window again: the workspace file, else the folder, else nothing.
  get slot(): string {
    return this.blank ? `blank:${this.blank}` : folderSlot(this.codeWorkspace ?? this.folder);
  }

  // Re-reads which folders exist from the entries.
  private syncFolders(): void {
    const { present, missing } = splitMissing(this.entries, (folder) => fs.existsSync(folder));
    this.folders = present.map((entry) => entry.path);
    for (const entry of missing) {
      this.startNotes.push(`${entry.path} does not exist and is left out of the workspace.`);
    }
  }

  // The name the window gives what it has open: the workspace's, else the folder's, "No folder" with none.
  label(): string {
    return this.codeWorkspace ? workspaceName(this.codeWorkspace, this.untitled) : folderLabel(this.folder);
  }

  private folderNames(): string[] {
    return this.folders.map((folder) => this.entries.find((entry) => entry.path === folder)?.name ?? "");
  }

  get webContentsId(): number {
    return this.window.webContents.id;
  }

  attention(): number {
    return attentionCount(this.statusItems.values());
  }

  get isBlank(): boolean {
    return Boolean(this.blank);
  }

  // The title VS Code would give this window: "<folder> - Argus Desktop".
  title(): string {
    return windowTitleFor(this.services.productName, this.codeWorkspace || this.folder ? this.label() : undefined);
  }

  // Closes this window for good (it is being replaced), after offering to save its unsaved editor tabs. False: the
  // user cancelled and the window stays.
  async closeReplaced(alreadyConfirmed = false): Promise<boolean> {
    if (!alreadyConfirmed && !(await this.confirmUnsaved())) {
      return false;
    }
    this.replaced = true;
    this.closeConfirmed = true;
    if (this.isAlive()) {
      this.window.close();
    }
    return true;
  }

  isAlive(): boolean {
    return Boolean(this.window) && !this.window.isDestroyed();
  }

  onShellReady(listener: () => void): void {
    this.readyListeners.push(listener);
  }

  // Window-page request that waits for an answer (a toast with buttons).
  askShell<T>(method: string, params: unknown): Promise<T> {
    return new Promise<T>((resolve) => {
      const id = this.nextShellRequest++;
      this.shellRequests.set(id, resolve as (value: unknown) => void);
      this.sendToShell({ kind: "request", id, method, params });
    });
  }

  private sendToShell(message: unknown): void {
    if (this.isAlive()) {
      this.window.webContents.send(SHELL_CHANNEL, message);
    }
  }
  shellEvent(name: string, params: unknown): void {
    this.sendToShell({ kind: "event", name, params });
  }

  appLog(text: string): void {
    this.logs.append("Argus Desktop", text);
    this.shellEvent("log.append", { channel: "Argus Desktop", text });
  }

  show(): void {
    if (!this.isAlive()) {
      return;
    }
    if (this.window.isMinimized()) {
      this.window.restore();
    }
    this.window.show();
    this.window.focus();
  }

  // An argus:// link (already rewritten): the host gets it once it has activated.
  deliverLink(link: string): void {
    this.show();
    const rewritten = rewriteArgusUri(link) ?? link;
    if (this.activated && this.bridge) {
      this.bridge.notify("uri.open", { uri: rewritten });
    } else {
      this.pendingLinks.push(rewritten);
    }
  }

  runCommand(command: string, args: unknown[] = []): void {
    this.bridge?.notify("command.run", { command, args });
  }

  private flatSettings(): Record<string, unknown> {
    const current = this.settings.read();
    return { ...current.user, ...current.workspace };
  }

  async start(): Promise<void> {
    const { services } = this;
    const userData = services.userData;
    this.logs = new LogFiles(path.join(userData, "logs", this.storeName));
    this.layoutStore = new LayoutStore(path.join(userData, "layouts"), this.key);
    const layout = this.layoutStore.load();
    this.workspaceState = new StateFile(path.join(userData, "workspaceState", `${this.storeName}.json`));
    this.settings = new SettingsStore(services.userSettingsFile, this.codeWorkspace ? undefined : this.folder, this.codeWorkspace, this.codeWorkspace ? this.folders : []);
    const settings = this.settings;
    for (const note of this.startNotes.splice(0)) {
      this.logs.append("Argus Desktop", `${note}\n`);
    }

    const replaced = this.replaces && !this.replaces.isDestroyed() ? this.replaces : undefined;
    const saved = replaced ? { ...replaced.getNormalBounds(), maximized: replaced.isMaximized() } : this.services.bounds.load(this.key);
    const fitted = saved ? fitBounds(saved, screen.getAllDisplays().map((display) => display.workArea)) : undefined;
    let position: { x?: number; y?: number } = fitted && fitted.x !== undefined ? { x: fitted.x, y: fitted.y } : {};
    if (!fitted && this.cascadeFrom && !this.cascadeFrom.isDestroyed()) {
      const around = this.cascadeFrom.getBounds();
      position = { x: around.x + 32, y: around.y + 32 };
    }
    const window = new BrowserWindow({
      width: fitted?.width ?? 1280,
      height: fitted?.height ?? 820,
      ...position,
      title: this.title(),
      backgroundColor: services.theme().vars["--vscode-editor-background"],
      show: false,
      webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false }
    });
    this.window = window;
    services.attach(this);
    if (fitted?.maximized) {
      window.maximize();
    }
    window.once("ready-to-show", () => window.show());
    // The window's title is the folder's, not the page's <title>.
    window.on("page-title-updated", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });
    // Nothing but our own pages may load in the window or its frames.
    window.webContents.on("will-frame-navigate", (event) => {
      if (!/^argus-(shell|webview):/i.test(event.url)) {
        event.preventDefault();
      }
    });
    // Shortcuts are caught here, before the page or a webview frame sees them, so they work wherever the focus is.
    window.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") {
        return;
      }
      const hit = services.keybindings.find((binding) => chordMatches(binding.chord, input));
      if (hit && !(this.terminalFocused && terminalKeepsKey(hit.chord, services.platform))) {
        event.preventDefault();
        this.shellEvent("shell.key", { command: hit.command, args: hit.args, when: hit.when });
      }
    });
    window.on("focus", () => this.bridge?.notify("window.focus", { focused: true }));
    window.on("blur", () => this.bridge?.notify("window.focus", { focused: false }));
    // Close to tray: the window hides, the extension host and the chats keep running. Only the last visible window
    // does that; closing one of several really closes it.
    window.on("close", (event) => {
      this.saveBounds();
      if (!services.isQuitting() && !this.replaced && services.closeToTray() && services.visibleCount() <= 1) {
        event.preventDefault();
        window.hide();
        return;
      }
      // A window that really closes asks about unsaved editor tabs first (quitting asked already, for every window).
      if (!services.isQuitting() && !this.closeConfirmed) {
        event.preventDefault();
        void this.confirmUnsaved().then((proceed) => {
          if (proceed && this.isAlive()) {
            this.closeConfirmed = true;
            window.close();
          }
        });
      }
    });
    const scheduleBounds = () => {
      clearTimeout(this.boundsTimer);
      this.boundsTimer = setTimeout(() => this.saveBounds(), 500);
    };
    window.on("resize", scheduleBounds);
    window.on("move", scheduleBounds);
    // A crashed or killed window page is reloaded; its panels, tabs, status bar and tree state are replayed by the
    // extension host when the new page says it is ready (the same path as a second shell.ready).
    window.webContents.on("render-process-gone", (_event, details) => {
      this.appLog(`The window page stopped (${details.reason}); reloading it.\n`);
      if (!services.isQuitting() && !window.isDestroyed()) {
        void window.loadURL("argus-shell://app/index.html").catch((error) => this.appLog(`Reloading the window page failed: ${error}\n`));
      }
    });
    window.on("closed", () => {
      clearTimeout(this.boundsTimer);
      // An untitled workspace lives only as long as its window (the user was asked to save it).
      if (this.untitled && this.codeWorkspace) {
        removeUntitled(services.userData, this.codeWorkspace);
      }
      void this.terminals?.killAll();
      for (const resolve of this.shellRequests.values()) {
        resolve(undefined);
      }
      this.shellRequests.clear();
      services.closed(this);
    });

    // The extension host.
    const hostLog = (line: string) => this.appLog(`[exthost] ${line}\n`);
    const child = utilityProcess.fork(path.join(__dirname, "exthost.js"), [], { serviceName: "Argus extension host", stdio: "pipe", env: { ...process.env } as Record<string, string> });
    this.host = child;
    child.stdout?.on("data", (chunk) => hostLog(String(chunk).trimEnd()));
    child.stderr?.on("data", (chunk) => hostLog(String(chunk).trimEnd()));
    child.on("exit", (code) => {
      hostLog(`exited with code ${code}`);
      this.host = undefined;
      if (!services.isQuitting() && this.isAlive()) {
        this.shellEvent("shell.notice", { severity: "error", message: `The Argus extension host stopped (exit code ${code}). Close the window and open it again.` });
      }
    });
    const bridge = new Bridge(
      {
        post: (message) => child.postMessage(message),
        listen(listener) {
          const wrapped = (message: unknown) => listener(message);
          child.on("message", wrapped);
          return () => void child.off("message", wrapped);
        }
      },
      hostLog
    );
    this.bridge = bridge;
    const terminals = new TerminalManager(
      { toShell: (name, params) => this.shellEvent(name, params), toHost: (name, params) => bridge.notify(name, params) },
      {
        settings: () => {
          const flat = this.flatSettings();
          const shell = flat["argus.desktop.terminal.shell"];
          const args = flat["argus.desktop.terminal.args"];
          return { shell: typeof shell === "string" ? shell : undefined, args: Array.isArray(args) ? args.map(String) : undefined };
        },
        folder: () => this.folder
      }
    );
    this.terminals = terminals;
    const self = this;
    this.removeFromHub = services.hub.add({
      id: this.id,
      get folder() {
        return self.folder;
      },
      notify: (name, params) => bridge.notify(name, params),
      readSettings: () => settings.read(),
      notifyShell: (name, params) => this.shellEvent(name, params)
    });

    // Events the window page needs to see (and the log files).
    for (const name of FORWARDED_TO_SHELL) {
      bridge.on(name, (params) => {
        // Quitting removes the Control Center's tabs one by one, and each reloads a page that is about to go.
        if (name === "webview.html" && this.shutdownPromise) {
          return;
        }
        if (name === "log.append") {
          this.logs.append(params.channel, params.text);
        } else if (name === "log.replace") {
          this.logs.replace(params.channel, params.text);
        } else if (name === "commands.changed") {
          this.knownCommands = params.commands;
        } else if (name === "statusbar.set") {
          this.statusItems.set(params.id, { text: params.text, visible: params.visible });
          services.statusChanged();
        } else if (name === "statusbar.dispose") {
          this.statusItems.delete(params.id);
          services.statusChanged();
        } else if (name === "webview.create") {
          // A replay for a reloaded window page names a panel that is already known: keep its page and state.
          const known = this.panels.get(params.id);
          this.panels.set(params.id, { html: known?.html ?? "", seq: known?.seq ?? 0, roots: params.options?.localResourceRoots ?? known?.roots ?? [], state: params.state ?? known?.state });
        } else if (name === "webview.html") {
          const entry = this.panels.get(params.id);
          if (entry) {
            entry.html = params.html;
            entry.seq = params.seq;
          }
        } else if (name === "webview.options") {
          const entry = this.panels.get(params.id);
          if (entry) {
            entry.roots = params.options.localResourceRoots;
          }
        } else if (name === "webview.dispose") {
          this.panels.delete(params.id);
        } else if (name === "terminal.open") {
          // A page that reloaded redraws the terminal from what it showed before.
          params = { ...params, buffer: terminals.scrollback(params.id) };
        } else if (name === "exthost.activated") {
          this.hostState = { kind: "activated" };
          this.activated = true;
          // The window opens on the board, unless last time's layout has it as a tab.
          if (!layout.tabs.some((tab) => tab.viewType === "argusControlCenter")) {
            bridge.notify("command.run", { command: "argus.openControlCenter", args: [] });
          }
          for (const link of this.pendingLinks.splice(0)) {
            bridge.notify("uri.open", { uri: link });
          }
        } else if (name === "editor.open") {
          if (typeof params.id === "string" && typeof params.uri === "string") {
            this.editorUris.set(params.id, params.uri);
          }
          this.noteOpenedFile(params);
        } else if (name === "editor.focus") {
          // A file shown again (Ctrl+P, an Explorer click, Open File on a tab that is already open) is the newest too.
          this.noteShownEditor(params.id);
        } else if (name === "exthost.failed") {
          this.hostState = { kind: "failed", error: params.error };
          this.appLog(`Extension failed to activate: ${params.error}\n`);
        }
        this.shellEvent(name, params);
      });
    }

    // State the host asks us to keep. globalState, user settings and secrets are the app's: every other window's
    // host hears about a change (HostHub).
    bridge.handle("state.update", ({ scope, key, value }) => {
      (scope === "global" ? services.globalState : this.workspaceState).update(key, value);
      services.hub.stateChanged(this.id, scope, key, value);
    });
    bridge.handle("settings.update", async ({ scope, key, value, folder }) => {
      await settings.update(scope, key, value, folder);
      services.hub.settingsChanged(this.id, scope);
    });
    bridge.on("theme.preview", ({ name }: { name?: string }) => services.themeChanged(name));
    bridge.handle("layout.save", ({ layout: next, final }) => this.layoutStore.save(next, { final: Boolean(final) }));
    // The debounced saves are events (nothing waits for them); only the final one is a request.
    bridge.on("layout.save", ({ layout: next }) => this.layoutStore.save(next, { final: false }));
    bridge.handle("secrets.get", ({ key }) => services.secrets.get(key));
    bridge.handle("secrets.store", ({ key, value }) => {
      services.secrets.store(key, value);
      services.hub.secretsChanged(this.id, key);
    });
    bridge.handle("secrets.delete", ({ key }) => {
      services.secrets.delete(key);
      services.hub.secretsChanged(this.id, key);
    });
    // Terminals: the processes live here.
    bridge.handle("terminal.create", async ({ id, spec }: { id: string; spec: Parameters<TerminalManager["create"]>[1] }) => {
      const { file } = terminals.create(String(id), spec ?? {});
      const pid = await terminals.pid(String(id));
      this.appLog(`terminal ${id}: started ${file}${pid ? ` (pid ${pid})` : ""}
`);
      return { pid };
    });
    bridge.handle("terminal.kill", ({ id }: { id: string }) => terminals.kill(String(id)));
    bridge.on("terminal.write", ({ id, data }: { id: string; data: string }) => terminals.input(String(id), String(data), false));
    bridge.handle("recent.list", () => services.recent.list());
    // Palette commands of the extension host that main answers.
    bridge.on("folders.pick", (params: { newWindow?: boolean }) => void this.pickFolder(Boolean(params?.newWindow)));
    bridge.on("folders.close", () => void services.closeFolder(this));
    bridge.on("folders.pickWorkspace", (params: { newWindow?: boolean }) => void this.pickWorkspace(Boolean(params?.newWindow)));
    bridge.on("folders.add", () => void this.addFolderDialog());
    bridge.on("folders.saveAs", () => void this.saveWorkspaceAs());
    bridge.on("folders.reveal", (params: { path?: string }) => this.revealFolder(params?.path));
    bridge.on("folders.clearRecent", () => this.clearRecent());
    bridge.handle("clipboard.write", ({ text }) => clipboard.writeText(String(text)));
    bridge.handle("clipboard.read", () => clipboard.readText());
    bridge.handle("shell.openExternal", async ({ url }: { url: string }) => {
      if (/^file:/i.test(url)) {
        return (await shell.openPath(fileURLToPath(url))) === "";
      }
      if (/^(https?|mailto):/i.test(url)) {
        await shell.openExternal(url);
        return true;
      }
      this.appLog(`Refused to open ${url.split(":")[0]}: link.\n`);
      return false;
    });

    // Dialogs: native, over the window.
    const parent = () => (this.isAlive() ? this.window : undefined);
    const showOpen = (properties: Electron.OpenDialogOptions["properties"], more: Electron.OpenDialogOptions = {}) => {
      const dialogOptions: Electron.OpenDialogOptions = { ...more, properties };
      const target = parent();
      return target ? dialog.showOpenDialog(target, dialogOptions) : dialog.showOpenDialog(dialogOptions);
    };
    bridge.handle("dialog.pickFolder", async () => {
      const result = await showOpen(["openDirectory", "createDirectory"], { title: "Choose a folder" });
      return result.canceled ? undefined : result.filePaths[0];
    });
    bridge.handle("dialog.open", async (params: Parameters<typeof openDialogOptions>[0]) => {
      const mapped = openDialogOptions(params, process.platform);
      const result = await showOpen(mapped.properties, { title: mapped.title, buttonLabel: mapped.buttonLabel, defaultPath: mapped.defaultPath, filters: mapped.filters });
      return result.canceled ? undefined : result.filePaths;
    });
    bridge.handle("dialog.save", async (params: Parameters<typeof saveDialogOptions>[0]) => {
      const saveOptions: Electron.SaveDialogOptions = saveDialogOptions(params);
      const target = parent();
      const result = target ? await dialog.showSaveDialog(target, saveOptions) : await dialog.showSaveDialog(saveOptions);
      return result.canceled ? undefined : result.filePath;
    });
    // Unsaved changes in a tab that is being closed.
    bridge.handle("dialog.confirmSave", async ({ name }: { name: string }) => {
      const options: Electron.MessageBoxOptions = { type: "warning", message: `Do you want to save the changes you made to ${name}?`, detail: "Your changes will be lost if you don't save them.", buttons: ["Save", "Don't Save", "Cancel"], defaultId: 0, cancelId: 2, noLink: true };
      const target = parent();
      const result = target ? await dialog.showMessageBox(target, options) : await dialog.showMessageBox(options);
      return (["save", "discard", "cancel"] as const)[result.response];
    });
    // The file changed on disk since it was opened, and the tab is being saved over it.
    bridge.handle("dialog.confirmOverwrite", async ({ name }: { name: string }) => {
      const options: Electron.MessageBoxOptions = { type: "warning", message: `${name} has changed on disk since you opened it.`, detail: "Saving now replaces the newer version on disk with yours.", buttons: ["Overwrite", "Discard My Changes", "Cancel"], defaultId: 2, cancelId: 2, noLink: true };
      const target = parent();
      const result = target ? await dialog.showMessageBox(target, options) : await dialog.showMessageBox(options);
      return (["overwrite", "revert", "cancel"] as const)[result.response];
    });
    bridge.handle("file.write", ({ path: file, text }: { path: string; text: string }) => writeFileAtomic(String(file), String(text)));

    const liveNotifications = new Set<Electron.Notification>();
    const notifyIfBackground = (params: { severity: "info" | "warning" | "error"; message: string; detail?: string }) => {
      const target = parent();
      if (!shouldNotify({ windowFocused: Boolean(target?.isFocused()), supported: Notification.isSupported(), disabled: Boolean(process.env.ARGUS_DESKTOP_NO_NOTIFICATIONS) })) {
        return;
      }
      const notification = new Notification({ ...notificationFor(params), silent: params.severity === "info" });
      liveNotifications.add(notification);
      notification.on("click", () => this.show());
      notification.on("close", () => liveNotifications.delete(notification));
      notification.show();
    };

    // Messages: a modal one is a native dialog, any other a toast in the window.
    bridge.handle("ui.showMessage", async (params: { severity: "info" | "warning" | "error"; message: string; modal: boolean; detail?: string; items: Array<{ handle: number; title: string; isCloseAffordance?: boolean }> }) => {
      if (!params.modal) {
        notifyIfBackground(params);
        return this.askShell<number | undefined>("ui.showMessage", params);
      }
      const buttons = params.items.map((item) => item.title);
      const close = params.items.findIndex((item) => item.isCloseAffordance);
      let cancelId = close;
      if (close < 0) {
        buttons.push(params.items.length ? "Cancel" : "OK");
        cancelId = params.items.length ? buttons.length - 1 : 0;
      }
      const messageOptions: Electron.MessageBoxOptions = { type: params.severity === "info" ? "info" : params.severity === "warning" ? "warning" : "error", message: params.message, detail: params.detail, buttons, cancelId, defaultId: 0, noLink: true };
      const target = parent();
      const result = target ? await dialog.showMessageBox(target, messageOptions) : await dialog.showMessageBox(messageOptions);
      const picked = params.items[result.response];
      return picked && result.response !== close ? picked.handle : undefined;
    });

    // VS Code's own commands that Argus calls.
    bridge.handle("command.execute", async ({ command, args }: { command: string; args?: unknown[] }) => {
      switch (command) {
        case "workbench.action.openSettings":
          // The Argus settings live in the Control Center's Settings tab (which has no way to take a search query).
          bridge.notify("command.run", { command: "argus.openSettings", args: [] });
          return undefined;
        case "workbench.action.openSettingsJson": {
          const file = services.userSettingsFile;
          if (!fs.existsSync(file)) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, "{}\n");
          }
          bridge.notify("command.run", { command: "argus.desktop.openInEditor", args: [file] });
          return undefined;
        }
        case "workbench.action.openEditorAtIndex":
          this.shellEvent("tab.focusIndex", { index: Number(args?.[0] ?? 0) });
          return undefined;
        case "vscode.openFolder": {
          const target = folderPath(args?.[0]);
          if (!target) {
            throw new Error("vscode.openFolder needs a folder.");
          }
          // A new window, or the existing one when that folder is already open.
          services.openFolder(target);
          return undefined;
        }
        default:
          if (/^workbench\.action\.focus.*EditorGroup$/.test(command)) {
            // One group of tabs: it is the one with the focus already.
            return undefined;
          }
          throw new Error(`command '${command}' not found`);
      }
    });

    // Settings edited outside the app (settings.json, the workspace's settings file, the .code-workspace file).
    this.watchSettingsFiles();

    bridge.notify("init", {
      extensionRoot: services.extensionRoot,
      userDataDir: userData,
      unpackaged: !app.isPackaged,
      folders: this.folders,
      folderNames: this.folderNames(),
      workspaceFile: this.codeWorkspace,
      workspaceName: this.codeWorkspace ? this.label() : undefined,
      settings: settings.read(),
      globalState: services.globalState.all(),
      workspaceState: this.workspaceState.all(),
      layout,
      focused: true,
      themeKind: services.theme().kind === "light" ? 1 : 2
    });
    if (!fs.existsSync(path.join(services.extensionRoot, "out", "extension.js"))) {
      hostLog("out/extension.js is missing; run npm run compile first.");
    }
    await window.loadURL("argus-shell://app/index.html");
    if (process.env.ARGUS_DESKTOP_DEVTOOLS) {
      window.webContents.openDevTools({ mode: "detach" });
    }
  }

  // ---- watching the settings files and the .code-workspace file ----------------------------------------------------

  private settingsChanged(): void {
    clearTimeout(this.settingsTimer);
    this.settingsTimer = setTimeout(() => {
      if (!this.isAlive() || !this.bridge) {
        return;
      }
      // The folders of a .code-workspace edited outside the app.
      if (this.codeWorkspace && this.syncWorkspaceFile()) {
        return; // the folders changed: that announced the settings too
      }
      this.announceSettings();
    }, 150);
  }

  // Tells the host and the page the settings as they are on disk now. A file that can't be read keeps the last good ones.
  private announceSettings(): void {
    const current = this.settings.readIfValid();
    if (current) {
      this.bridge?.notify("settings.changed", current);
      this.shellEvent("settings.changed", { settings: { ...current.user, ...current.workspace } });
      this.services.themeChanged();
    } else {
      this.appLog("A settings file could not be read; keeping the last good settings.\n");
    }
  }

  // Watch the folder: editors replace the file by renaming, which ends a watch on the file itself.
  private watchFile(file: string): boolean {
    try {
      const name = path.basename(file);
      const watcher = fs.watch(path.dirname(file), (_event, changed) => {
        if (!changed || changed === name) {
          this.settingsChanged();
        }
      });
      watcher.on("error", () => {});
      this.watchers.push(watcher);
      return true;
    } catch (error) {
      this.appLog(`Not watching ${file}: ${(error as Error).message}\n`);
      return false;
    }
  }

  // (Re)starts the watchers: user settings, the workspace's file, and each folder's own settings in a workspace.
  private watchSettingsFiles(): void {
    this.watchers.forEach((watcher) => watcher.close());
    this.watchers = [];
    this.watchFile(this.services.userSettingsFile);
    const files = [this.settings.workspaceFile, ...this.settings.folderFiles].filter((file): file is string => Boolean(file));
    for (const file of files) {
      // Never create <folder>/.vscode: if it is missing, wait for it to appear.
      const dir = path.dirname(file);
      if (fs.existsSync(dir)) {
        this.watchFile(file);
        continue;
      }
      try {
        const parentWatcher = fs.watch(path.dirname(dir), (_event, changed) => {
          if (changed === path.basename(dir) && fs.existsSync(dir)) {
            parentWatcher.close();
            this.watchers.splice(this.watchers.indexOf(parentWatcher), 1);
            this.watchFile(file);
            this.settingsChanged();
          }
        });
        parentWatcher.on("error", () => {});
        this.watchers.push(parentWatcher);
      } catch (error) {
        this.appLog(`Not watching ${file}: ${(error as Error).message}\n`);
      }
    }
  }

  // ---- workspaces ---------------------------------------------------------------------------------------------------

  private folderSpec() {
    return { folders: this.folders, folderNames: this.folderNames(), workspaceFile: this.codeWorkspace, workspaceName: this.codeWorkspace ? this.label() : undefined };
  }

  // The window's folders (or which file it is on) changed: the host, the page, the title and the watchers follow.
  private foldersChanged(): void {
    this.syncFolders();
    for (const note of this.startNotes.splice(0)) {
      this.appLog(`${note}
`);
    }
    this.settings.setWorkspace(this.codeWorkspace, this.folders);
    this.bridge?.notify("folders.changed", this.folderSpec());
    if (this.isAlive()) {
      this.window.setTitle(this.title());
    }
    this.shellEvent("workspace.changed", { folder: this.folder ?? "", folders: this.folders, folderLabel: this.label(), workspaceFile: this.codeWorkspace, untitled: this.untitled });
    this.watchSettingsFiles();
    this.announceSettings();
    // The recent list's page and the File menu (Close Folder / Close Workspace) follow too.
    this.services.recentChanged();
  }

  // The .code-workspace file changed on disk: true when its folders did (and the window followed).
  private syncWorkspaceFile(): boolean {
    const file = this.codeWorkspace;
    if (!file) {
      return false;
    }
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      return false; // deleted or being replaced: keep what is open
    }
    const parsed = parseWorkspaceFile(text, file);
    if (!parsed) {
      this.appLog(`${file} could not be read; keeping the folders it had.\n`);
      return false;
    }
    const describe = (list: readonly WorkspaceFolderEntry[]) => JSON.stringify(list.map((entry) => [folderKey(entry.path), entry.name ?? ""]));
    if (describe(parsed.folders) === describe(this.entries)) {
      this.entries = parsed.folders;
      return false;
    }
    this.entries = parsed.folders;
    this.foldersChanged();
    return true;
  }

  // Writes the window's folders into its .code-workspace file (the rest of the file stays as it is).
  // False: the file could not be read (only a missing file counts as new), so it was left as it was.
  private writeWorkspaceFolders(): boolean {
    const file = this.codeWorkspace;
    if (!file) {
      return true;
    }
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.shellEvent("shell.notice", { severity: "error", message: `${file} could not be read, so Argus did not change its folders: ${(error as Error).message}` });
        return false;
      }
    }
    if (text.trim() !== "" && !parseWorkspaceFile(text, file)) {
      this.shellEvent("shell.notice", { severity: "error", message: `${file} could not be read, so Argus did not change its folders` });
      return false;
    }
    const next = text.trim() === "" ? formatWorkspaceFile(file, this.entries) : editWorkspaceFolders(text, file, this.entries.map((entry) => ({ ...entry, relative: entry.raw === "" && !this.untitled })));
    writeFileAtomic(file, next);
    this.entries = parseWorkspaceFile(next, file)?.folders ?? this.entries;
    return true;
  }

  // The window is on `file` from now on: its saved layout, workspace state and bounds are filed under the file's key, so
  // the tabs it has open come along (and a later open of the file restores them).
  private moveTo(file: string, untitled: boolean): void {
    const userData = this.services.userData;
    const nextKey = workspaceKey(file);
    if (nextKey !== this._key) {
      const layouts = path.join(userData, "layouts");
      const before = path.join(layouts, layoutFileName(this._key));
      if (fs.existsSync(before)) {
        fs.copyFileSync(before, path.join(layouts, layoutFileName(nextKey)));
      }
      // Saves still on their way (the layout is saved a moment after a change) land in the new file.
      this.layoutStore = new LayoutStore(layouts, nextKey);
      const stateFile = path.join(userData, "workspaceState", `${nextKey}.json`);
      writeJsonAtomic(stateFile, this.workspaceState.all());
      this.workspaceState = new StateFile(stateFile);
    }
    this.logs.moveTo(path.join(userData, "logs", nextKey));
    this._key = nextKey;
    this.blank = undefined;
    this.codeWorkspace = file;
    this.untitled = untitled;
    this.untitledDiscarded = false;
  }

  // Add Folder to Workspace: a second folder turns a one-folder window into an untitled workspace.
  async addFolders(picked: readonly string[]): Promise<void> {
    const known = new Set(this.entries.map((entry) => folderKey(entry.path)));
    const fresh: string[] = [];
    for (const item of picked) {
      const folder = path.resolve(item);
      const key = folderKey(folder);
      if (!known.has(key) && fs.existsSync(folder) && fs.statSync(folder).isDirectory()) {
        known.add(key);
        fresh.push(folder);
      }
    }
    if (fresh.length === 0) {
      return;
    }
    const added = fresh.map((folder) => ({ path: folder, raw: "" }));
    if (this.codeWorkspace) {
      const before = this.entries;
      this.entries = [...this.entries, ...added];
      if (!this.writeWorkspaceFolders()) {
        this.entries = before;
        return;
      }
    } else {
      const dir = path.join(untitledWorkspaceDir(this.services.userData), randomUUID().slice(0, 8));
      const file = path.join(dir, `workspace${WORKSPACE_EXTENSION}`);
      const text = formatWorkspaceFile(file, [...this.entries, ...added]);
      writeFileAtomic(file, text);
      this.entries = parseWorkspaceFile(text, file)?.folders ?? [];
      this.moveTo(file, true);
    }
    this.foldersChanged();
  }

  // Remove Folder from Workspace. The last one closes the workspace; a one-folder window just closes the folder.
  async removeFolder(folder: string): Promise<void> {
    const key = folderKey(folder);
    const next = this.entries.filter((entry) => folderKey(entry.path) !== key);
    if (next.length === this.entries.length) {
      return;
    }
    if (!this.codeWorkspace || next.length === 0) {
      await this.services.closeFolder(this);
      return;
    }
    const before = this.entries;
    this.entries = next;
    if (!this.writeWorkspaceFolders()) {
      this.entries = before;
      return;
    }
    this.foldersChanged();
  }

  // Save Workspace As: asks for a file, writes the folders (and, in a workspace, its settings) there and moves the window
  // to it. A one-folder window becomes a workspace of that folder. False when nothing was saved.
  async saveWorkspaceAs(): Promise<boolean> {
    if (!this.entries.length) {
      this.shellEvent("shell.notice", { severity: "info", message: "There is no folder to save: open or add a folder first." });
      return false;
    }
    const first = this.folder ?? this.entries[0].path;
    const options: Electron.SaveDialogOptions = {
      title: "Save Workspace",
      buttonLabel: "Save",
      defaultPath: path.join(this.codeWorkspace && !this.untitled ? path.dirname(this.codeWorkspace) : path.dirname(first), `workspace${WORKSPACE_EXTENSION}`),
      filters: [{ name: "Workspace", extensions: ["code-workspace"] }]
    };
    const target = this.isAlive() ? this.window : undefined;
    const result = target ? await dialog.showSaveDialog(target, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) {
      return false;
    }
    const file = path.resolve(isWorkspaceFile(result.filePath) ? result.filePath : `${result.filePath}${WORKSPACE_EXTENSION}`);
    if (this.codeWorkspace && folderKey(file) === folderKey(this.codeWorkspace)) {
      return true; // saving over itself
    }
    if (this.services.windowForWorkspace(file, this)) {
      this.shellEvent("shell.notice", { severity: "error", message: `${file} is open in another window, so this workspace was not saved there.` });
      return false;
    }
    // A copy of a saved workspace keeps everything in it (comments, remote folders, launch, extensions, settings): only the
    // folder list is rewritten, with paths made relative to the new place. Without an old file it is written fresh.
    let oldText: string | undefined;
    if (this.codeWorkspace) {
      try {
        const read = fs.readFileSync(this.codeWorkspace, "utf8");
        oldText = read.trim() !== "" && parseWorkspaceFile(read, this.codeWorkspace) ? read : undefined;
      } catch {
        // the old file is gone: nothing to copy
      }
    }
    const kept = this.entries.map((entry) => ({ path: entry.path, name: entry.name, raw: entry.raw, relative: this.untitled || !this.codeWorkspace || (entry.raw !== undefined && !path.isAbsolute(entry.raw)) }));
    const text = oldText !== undefined ? editWorkspaceFolders(oldText, file, kept) : formatWorkspaceFile(file, kept);
    try {
      writeFileAtomic(file, text);
    } catch (error) {
      this.shellEvent("shell.notice", { severity: "error", message: `Could not save ${file}: ${(error as Error).message}` });
      return false;
    }
    const wasUntitled = this.untitled ? this.codeWorkspace : undefined;
    this.entries = parseWorkspaceFile(text, file)?.folders ?? this.entries;
    this.moveTo(file, false);
    this.foldersChanged();
    if (wasUntitled) {
      removeUntitled(this.services.userData, wasUntitled);
    }
    this.services.recent.add(file, "workspace");
    this.services.recentChanged();
    return true;
  }

  // The native pickers for Add Folder to Workspace and Open Workspace from File.
  async addFolderDialog(): Promise<void> {
    const options: Electron.OpenDialogOptions = { properties: ["openDirectory", "createDirectory", "multiSelections"], title: "Add Folder to Workspace", buttonLabel: "Add", defaultPath: this.folder ? path.dirname(this.folder) : undefined };
    const target = this.isAlive() ? this.window : undefined;
    const result = target ? await dialog.showOpenDialog(target, options) : await dialog.showOpenDialog(options);
    if (!result.canceled && result.filePaths.length) {
      await this.addFolders(result.filePaths);
    }
  }

  async pickWorkspace(newWindow: boolean): Promise<void> {
    const options: Electron.OpenDialogOptions = { properties: ["openFile"], title: "Open Workspace from File", filters: [{ name: "Workspace", extensions: ["code-workspace"] }], defaultPath: this.folder ? path.dirname(this.folder) : undefined };
    const target = this.isAlive() ? this.window : undefined;
    const result = target ? await dialog.showOpenDialog(target, options) : await dialog.showOpenDialog(options);
    if (!result.canceled && result.filePaths[0]) {
      await this.services.openFrom(this, result.filePaths[0], { newWindow });
    }
  }

  get hasFolders(): boolean {
    return this.folders.length > 0 || Boolean(this.codeWorkspace);
  }

  // The unsaved (untitled) workspace is about to be forgotten: Save / Don't Save / Cancel. False: do not close.
  private confirmUntitled(): Promise<boolean> {
    if (!this.untitled || this.untitledDiscarded || !this.isAlive()) {
      return Promise.resolve(true);
    }
    this.askingUntitled ??= (async () => {
      try {
        this.show();
        const result = await dialog.showMessageBox(this.window, {
          type: "warning",
          message: "Do you want to save your workspace?",
          detail: `It lists ${this.entries.length} folder${this.entries.length === 1 ? "" : "s"} and has not been saved to a file. Without saving, closing the window forgets the list (the folders themselves are not touched).`,
          buttons: ["Save...", "Don't Save", "Cancel"],
          defaultId: 0,
          cancelId: 2,
          noLink: true
        });
        if (result.response === 2) {
          return false;
        }
        if (result.response === 0) {
          return this.saveWorkspaceAs();
        }
        this.untitledDiscarded = true;
        return true;
      } finally {
        this.askingUntitled = undefined;
      }
    })();
    return this.askingUntitled;
  }

  // Messages from this window's page (ipcMain, routed by the sender).
  onShellMessage(message: { kind: string; name?: string; params?: any; id?: number; result?: unknown }): void {
    const bridge = this.bridge;
    if (!bridge) {
      return;
    }
    if (message.kind === "response") {
      this.shellRequests.get(message.id as number)?.(message.result);
      this.shellRequests.delete(message.id as number);
      return;
    }
    if (message.kind !== "event" || !message.name) {
      return;
    }
    if (message.name === "shell.ready") {
      this.pageReadyAt = Date.now();
      // A second shell.ready is a reloaded page (a crash): answers it was waiting for will never come.
      if (this.shellReadyCount++ > 0) {
        for (const resolve of this.shellRequests.values()) {
          resolve(undefined);
        }
        this.shellRequests.clear();
      }
      this.shellEvent("shell.init", { terminalPanel: this.workspaceState.all()[TERMINAL_PANEL_STATE_KEY], sidebar: this.workspaceState.all()[SIDEBAR_STATE_KEY], explorer: this.workspaceState.all()[EXPLORER_STATE_KEY], recent: this.services.recent.entries(), folderLabel: this.label(), folders: this.folders, workspaceFile: this.codeWorkspace, untitled: this.untitled, theme: this.services.theme(), logs: this.logs.snapshot(), commands: this.knownCommands, folder: this.folder, host: this.hostState, contributes: this.services.contributes, keybindings: this.services.keybindings, platform: process.platform, settings: this.flatSettings() });
      if (this.shellReadyCount === 1) {
        for (const listener of this.readyListeners.splice(0)) {
          listener();
        }
      }
    }
    if (message.name === "explorer.list") {
      void this.explorer.list(Number(message.params?.seq), String(message.params?.dir ?? ""));
      return;
    }
    if (message.name === "explorer.watch") {
      this.explorer.watch(Array.isArray(message.params?.dirs) ? message.params.dirs.map(String) : []);
      // macOS can drop the event of a file saved just before a watcher is added, so look at the settings files again.
      this.settingsChanged();
      return;
    }
    if (message.name === "explorer.create") {
      void this.explorer.create(String(message.params?.parent ?? ""), String(message.params?.name ?? ""), message.params?.kind === "folder" ? "folder" : "file");
      return;
    }
    if (message.name === "explorer.rename") {
      void this.explorer.rename(String(message.params?.path ?? ""), String(message.params?.name ?? ""));
      return;
    }
    if (message.name === "explorer.delete") {
      void this.explorer.remove(String(message.params?.path ?? ""));
      return;
    }
    if (message.name === "explorer.copyPath") {
      this.explorer.copyPath(String(message.params?.path ?? ""), Boolean(message.params?.relative));
      return;
    }
    if (message.name === "explorer.reveal") {
      this.explorer.reveal(String(message.params?.path ?? ""));
      return;
    }
    if (message.name === "explorer.terminal") {
      this.explorer.openTerminal(String(message.params?.path ?? ""), Boolean(message.params?.dir));
      return;
    }
    if (message.name === "explorer.state") {
      // Which folders are open in the Explorer, and whether its section is: kept with the window's workspace state.
      const expanded = Array.isArray(message.params?.expanded) ? message.params.expanded.filter((entry: unknown) => typeof entry === "string") : [];
      this.workspaceState.update(EXPLORER_STATE_KEY, { expanded, open: message.params?.open !== false });
      return;
    }
    if (message.name === "terminalPanel.state") {
      // The terminal panel's shown/hidden and height, kept with the window's workspace state (the shells are not).
      const height = Number(message.params?.height);
      this.workspaceState.update(TERMINAL_PANEL_STATE_KEY, { open: message.params?.open === true, height: Number.isFinite(height) ? Math.round(height) : undefined });
      return;
    }
    if (message.name === "sidebar.state") {
      const width = Number(message.params?.width);
      if (Number.isFinite(width)) {
        this.workspaceState.update(SIDEBAR_STATE_KEY, { width: Math.round(width) });
      }
      return;
    }
    if (message.name === "files.request") {
      void this.sendFileList(Number(message.params?.seq));
      return;
    }
    if (message.name === "folders.open") {
      const target = String(message.params?.path ?? "");
      if (target) {
        void this.services.openFrom(this, target, { newWindow: Boolean(message.params?.newWindow) });
      }
      return;
    }
    if (message.name === "folders.pick") {
      void this.pickFolder(Boolean(message.params?.newWindow));
      return;
    }
    if (message.name === "folders.close") {
      void this.services.closeFolder(this);
      return;
    }
    if (message.name === "folders.pickWorkspace") {
      void this.pickWorkspace(Boolean(message.params?.newWindow));
      return;
    }
    if (message.name === "folders.add") {
      void this.addFolderDialog();
      return;
    }
    if (message.name === "folders.remove") {
      void this.removeFolder(String(message.params?.path ?? ""));
      return;
    }
    if (message.name === "folders.saveAs") {
      void this.saveWorkspaceAs();
      return;
    }
    if (message.name === "folders.reveal") {
      this.revealFolder(typeof message.params?.path === "string" ? message.params.path : undefined);
      return;
    }
    if (message.name === "folders.removeRecent") {
      this.services.recent.remove(String(message.params?.path ?? ""));
      this.services.recentChanged();
      return;
    }
    if (message.name === "folders.clearRecent") {
      this.clearRecent();
      return;
    }
    if (message.name === "terminal.input") {
      this.terminals?.input(String(message.params?.id), String(message.params?.data ?? ""));
      return;
    }
    if (message.name === "terminal.focused") {
      this.terminalFocused = Boolean(message.params?.focused);
      return;
    }
    if (message.name === "shell.openUrl") {
      const url = String(message.params?.url ?? "");
      if (/^(https?|mailto):/i.test(url)) {
        void shell.openExternal(url);
      }
      return;
    }
    if (message.name === "terminal.resize") {
      this.terminals?.resize(String(message.params?.id), Number(message.params?.cols), Number(message.params?.rows));
      return;
    }
    if (message.name === "shell.edit") {
      const contents = this.window.webContents;
      const action = message.params?.action;
      if (action === "cut" || action === "copy" || action === "paste" || action === "selectAll") {
        const run = { cut: () => contents.cut(), copy: () => contents.copy(), paste: () => contents.paste(), selectAll: () => contents.selectAll() };
        run[action as keyof typeof run]();
      }
      return;
    }
    if (message.name === "webview.state") {
      const entry = this.panels.get(message.params?.id);
      if (entry) {
        entry.state = message.params.state;
      }
    }
    if (FORWARDED_FROM_SHELL.has(message.name)) {
      if (message.name === "editor.viewState" && message.params?.active && Date.now() - this.pageReadyAt > 3000) {
        // The user clicked a tab (the page also reports the restored tab as active just after it loads: not counted).
        this.noteShownEditor(message.params.id);
      }
      if (message.name === "webview.closed") {
        this.panels.delete(message.params?.id);
      }
      bridge.notify(message.name, message.params);
    }
  }

  private noteShownEditor(id: unknown): void {
    const uri = typeof id === "string" ? this.editorUris.get(id) : undefined;
    if (uri) {
      this.noteOpenedFile({ uri });
    }
  }

  // A file the user opened in an editor tab goes to the front of the recent files (a tab restored at start-up does not).
  private noteOpenedFile(params: { uri?: unknown; placeholder?: unknown; replay?: unknown }): void {
    if (params.placeholder || params.replay || typeof params.uri !== "string" || !path.isAbsolute(params.uri)) {
      return;
    }
    const key = "argus.desktop.recentFiles";
    this.workspaceState.update(key, addRecentFile(parseRecentFiles(this.workspaceState.all()[key]), params.uri));
  }

  // Answers the page's Go to File: the cached list at once (if there is one), then the rebuilt one. `seq` is the page's
  // request number, so it can ignore answers to an older request.
  private async sendFileList(seq: number): Promise<void> {
    const recent = () => parseRecentFiles(this.workspaceState.all()["argus.desktop.recentFiles"]).filter((file) => fs.existsSync(file));
    const cached = this.fileIndex.cached();
    if (cached) {
      this.shellEvent("files.list", { seq, cap: INDEX_CAP, ...cached, recent: recent(), building: true });
    } else {
      this.shellEvent("files.list", { seq, cap: INDEX_CAP, folders: this.folders, files: this.folders.map(() => []), capped: false, recent: recent(), building: true });
    }
    try {
      const list = await this.fileIndex.refresh();
      this.shellEvent("files.list", { seq, cap: INDEX_CAP, ...list, recent: recent(), building: false });
    } catch (error) {
      this.appLog(`Go to File: could not list the files: ${error instanceof Error ? error.message : String(error)}
`);
      this.shellEvent("files.list", { seq, cap: INDEX_CAP, folders: this.folders, files: this.folders.map(() => []), capped: false, recent: recent(), building: false });
    }
  }

  recentChanged(recent: RecentEntry[]): void {
    this.shellEvent("recent.changed", { recent });
  }

  // The native folder picker, then the usual way of opening what it returned.
  async pickFolder(newWindow: boolean): Promise<void> {
    const options: Electron.OpenDialogOptions = { properties: ["openDirectory", "createDirectory"], title: "Open Folder", defaultPath: this.folder ? path.dirname(this.folder) : undefined };
    const target = this.isAlive() ? this.window : undefined;
    const result = target ? await dialog.showOpenDialog(target, options) : await dialog.showOpenDialog(options);
    if (!result.canceled && result.filePaths[0]) {
      await this.services.openFrom(this, result.filePaths[0], { newWindow });
    }
  }

  // Show a folder of this window in the file manager (the first one by default).
  revealFolder(target?: string): void {
    const folder = target && this.folders.includes(target) ? target : this.folder;
    if (folder) {
      shell.showItemInFolder(folder);
    }
  }

  private clearRecent(): void {
    this.services.recent.clear();
    this.services.recentChanged();
  }

  themeChanged(theme: Theme): void {
    this.shellEvent("theme.changed", { theme });
  }

  private saveBounds(): void {
    if (!this.isAlive()) {
      return;
    }
    const normal = this.window.getNormalBounds();
    this.services.bounds.save(this.key, { x: normal.x, y: normal.y, width: normal.width, height: normal.height, maximized: this.window.isMaximized() });
  }

  // Unsaved editor tabs: Save All / Don't Save / Cancel. False means "do not close". A host that is gone or does not
  // answer within a few seconds never traps the window.
  async confirmUnsaved(): Promise<boolean> {
    return (await this.confirmEditors()) && (await this.confirmUntitled());
  }

  private confirmEditors(): Promise<boolean> {
    this.askingUnsaved ??= (async () => {
      try {
        const bridge = this.bridge;
        if (!bridge || !this.host || !this.isAlive()) {
          return true;
        }
        const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 3000));
        const names = await Promise.race([bridge.call<string[]>("editors.dirty").catch(() => undefined), timeout]);
        if (!names || names.length === 0) {
          return true;
        }
        this.show();
        const shown = names.slice(0, 8).join('\n') + (names.length > 8 ? '\n... and ' + (names.length - 8) + ' more' : '');
        const heading = names.length === 1 ? 'Do you want to save the changes you made to ' + names[0] + '?' : 'Do you want to save the changes you made to ' + names.length + ' files?';
        const detail = (names.length === 1 ? '' : shown + '\n\n') + "Your changes will be lost if you don't save them.";
        const result = await dialog.showMessageBox(this.window, { type: 'warning', message: heading, detail, buttons: [names.length === 1 ? 'Save' : 'Save All', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2, noLink: true });
        if (result.response === 2) {
          return false;
        }
        if (result.response === 0) {
          return Boolean(await bridge.call<boolean>("editors.saveAll").catch(() => false));
        }
        return true;
      } finally {
        this.askingUnsaved = undefined;
      }
    })();
    return this.askingUnsaved;
  }

  // Lets the extension dispose itself (it saves the layout first), then stops the process. Never waits more than 3s.
  shutdown(): Promise<void> {
    this.shutdownPromise ??= (async () => {
      this.removeFromHub?.();
      this.fileIndex.dispose();
      this.explorer.dispose();
      clearTimeout(this.settingsTimer);
      this.watchers.forEach((watcher) => watcher.close());
      this.watchers = [];
      // The processes of every terminal, and what they started.
      await this.terminals?.killAll();
      const child = this.host;
      const bridge = this.bridge;
      if (!child || !bridge) {
        return;
      }
      await Promise.race([bridge.call("shutdown").catch(() => {}), new Promise((resolve) => setTimeout(resolve, 3000))]);
      child.kill();
    })();
    return this.shutdownPromise;
  }
}

function folderPath(argument: unknown): string | undefined {
  if (typeof argument === "string") {
    return argument;
  }
  if (argument && typeof argument === "object" && typeof (argument as { path?: unknown }).path === "string") {
    return URI.from({ scheme: (argument as { scheme?: string }).scheme ?? "file", path: (argument as { path: string }).path }).fsPath;
  }
  return undefined;
}


// The key a window with this folder or workspace file is found by ("" for none).
export const folderSlot = (target: string | undefined): string => (target ? folderKey(target) : "");

// The workspace file of a .code-workspace, or undefined when it cannot be read.
export function readWorkspaceFile(file: string): ReturnType<typeof parseWorkspaceFile> {
  try {
    return parseWorkspaceFile(fs.readFileSync(file, "utf8"), file);
  } catch {
    return undefined;
  }
}

// Deletes an untitled workspace's folder, and only that: never anything outside <userData>/Workspaces.
function removeUntitled(userData: string, file: string): void {
  const root = untitledWorkspaceDir(userData);
  const dir = path.dirname(file);
  if (path.dirname(dir) === root) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
