import { createSdkMcpServer, getSessionMessages, query, tool, type PermissionResult, type PermissionUpdate, type Query, type RewindFilesResult, type SDKMessage, type SDKMessageOrigin, type SDKUserMessage, type SessionCronSummary, type SlashCommand, type StopHookInput } from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { EventEmitter } from "events";
import { z } from "zod";
import { MessageQueue, type QueueAction } from "../host/messageQueue";
import { ShellRunner } from "../host/shell";
import { earlierMessages, savedHistory, type EarlierMessages } from "../host/compaction";
import { hasTranscript, readTranscript } from "../host/restore";
import { chromeArgs, withLocalCommands } from "../../src/chat/localCommands";
import type { PanelKind } from "../../src/chat/panels";
import type { NewAgentRequest, SessionState } from "../../src/chat/daemonProtocol";
import { countMcpIssues, toMcpServers, type McpStatus } from "../../src/chat/panels/mcp";
import { isSignInError, signedOut } from "../../src/chat/claudeLogin";
import { textOf } from "../../src/chat/conversationText";
import { applySetup, PROJECT_TOOLS, type projectThreads, type SetupChange } from "./projects";
import { projectPrompt } from "../../src/chat/projectPrompt";
import { addThread, isProjectNote, notesDir, projectOfSession, readInstructions, readMemoryIndex, readThread } from "../../src/services/argusProjects";
import { uniquePaths } from "../../src/services/paths";
import { EFFORT_LEVELS, MAX_WIDGET_HEIGHT, SHOW_HTML_TOOL, UPDATE_HTML_TOOL, UPDATE_SETUP_TOOL, WIDGET_SCRIPT_HOSTS, type ChatMeta, type ChatStatus, type EffortLevel, type HostMessage, type PermissionDecision, type PermissionMode, type PermissionRequest, type QueuedMessage } from "../../src/chat/protocol";

export interface AgentSessionOptions {
  sessionId?: string;
  cwd: string;
  resume: boolean;
  title?: string;
  claudePath?: string;
  additionalDirectories: string[];
  model?: string;
  effort?: EffortLevel;
  permissionMode: PermissionMode;
  textOnly: boolean;
  // Claude in Chrome; unset leaves the CLI's default.
  chrome?: boolean;
  color?: string;
  // Turn Remote Control on whenever the process starts (Claude Code's remoteControlAtStartup).
  remoteControlAtStartup?: boolean;
  hiddenModels: string[];
  preferWidgets?: boolean;
  env: Record<string, string | undefined>;
  log(line: string): void;
  refreshPanel(kind: PanelKind): void;
  // Returns false when no window has this chat open to start the agent.
  newAgent(request: NewAgentRequest): boolean;
  threads?: ReturnType<typeof projectThreads>;
}

const PREFER_WIDGETS_PROMPT = "When a reply explains a flow, sequence, structure, timeline, status or how numbers relate, show it with the mcp__argus__show_html tool as well as, or instead of, text. Keep short or plain answers as text.";

// The SDK runtime has these, but sdk.d.ts doesn't declare them.
type RemoteControlQuery = Query & {
  enableRemoteControl?(enabled: boolean, name?: string): Promise<{ session_url?: string }>;
  getChromeBrowsers?(): Promise<{ browsers?: { device_id: string; name: string; os_platform?: string; current?: boolean }[] }>;
  selectChromeBrowser?(deviceId: string): Promise<unknown>;
  getSettings?(): Promise<{ effective?: Record<string, unknown>; applied?: { effort?: string | null; advisor?: string | null; ultracode?: boolean } }>;
};

export interface SessionSettings {
  effective: Record<string, unknown>;
  effort?: string | null;
  advisor?: string | null;
  ultracode?: boolean;
}

class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiting?: (result: IteratorResult<SDKUserMessage>) => void;
  private closed = false;

  push(item: SDKUserMessage): void {
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = undefined;
      resolve({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  close(): void {
    this.closed = true;
    this.waiting?.({ value: undefined, done: true });
    this.waiting = undefined;
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item) {
          return Promise.resolve({ value: item, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => (this.waiting = resolve));
      }
    };
  }
}

const FIVE_MINUTES = 5 * 60_000;
const ONE_HOUR = 60 * 60_000;
const RESULT_TURN_MS = 5_000;

function parseTtl(value: unknown): number | undefined {
  return value === "5m" ? FIVE_MINUTES : value === "1h" ? ONE_HOUR : undefined;
}

function readSettings(file: string): { promptCacheTtl?: unknown; respondToBashCommands?: unknown; env?: Record<string, unknown> } {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

const settingsFiles = (cwd: string) => [path.join(cwd, ".claude", "settings.local.json"), path.join(cwd, ".claude", "settings.json"), path.join(os.homedir(), ".claude", "settings.json")];

// Settings and env beat the account default, in the order the CLI reads them (local over project over user).
function configuredCacheTtl(cwd: string): number | undefined {
  const settings = settingsFiles(cwd).map(readSettings);
  const fromEnv = parseTtl(process.env.CLAUDE_CODE_PROMPT_CACHE_TTL) ?? settings.map((entry) => parseTtl(entry.env?.CLAUDE_CODE_PROMPT_CACHE_TTL)).find((ttl) => ttl);
  return fromEnv ?? settings.map((entry) => parseTtl(entry.promptCacheTtl)).find((ttl) => ttl);
}

function respondsToShell(cwd: string): boolean {
  return settingsFiles(cwd).map(readSettings).find((entry) => typeof entry.respondToBashCommands === "boolean")?.respondToBashCommands !== false;
}

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

interface Pending {
  request: PermissionRequest;
  suggestions?: PermissionUpdate[];
  resolve(result: PermissionResult): void;
}

function alwaysLabel(suggestions: PermissionUpdate[] | undefined): string | undefined {
  const labels = (suggestions ?? []).flatMap((update) => {
    if (update.type === "addRules") {
      return update.rules.map((rule) => (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName));
    }
    return update.type === "setMode" ? [`switch to ${update.mode}`] : [];
  });
  return labels.length > 0 ? labels.join(", ") : undefined;
}

export class AgentSession {
  public readonly sessionId: string;
  public meta: ChatMeta;
  private readonly emitter = new EventEmitter();
  private historyRead = false;
  private input = new InputQueue();
  private readonly pending = new Map<string, Pending>();
  private q?: Query;
  private sentName?: string;
  private backgroundTasks = 0;
  // Runs from a background task's end until the CLI starts the turn that reads its result, or a few seconds if none comes.
  private resultDue?: NodeJS.Timeout;
  public lastMessage?: string;
  // Whether the turn now running was started by the project conversation, and the last top-level text it wrote.
  public reportTurn = false;
  public turnReply?: string;
  // Turns the CLI has announced as started and not yet finished; above 0 at a result, an earlier turn's result is arriving.
  public openTurns = 0;
  // True while the CLI goes idle with turns still counted open: the result held back for them was the last one.
  public heldTurnEnded = false;
  // When the current Claude process started; until one starts, when the chat was created.
  public processStartedAt = Date.now();
  private historyLoaded?: Promise<SDKMessage[]>;
  private aliases = new Map<string, string>();
  private turnFiles = new Set<string>();
  private readonly queue = new MessageQueue({
    submit: (entry) => this.input.push(this.userMessage(entry.uuid, entry.text, entry.images, entry.origin)),
    cancel: (uuid) => this.cancelQueued(uuid),
    interrupt: () => this.interrupt().catch((error) => this.options.log(`interrupt ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`)),
    started: (entry) => {
      this.beginTurn(entry.report);
      this.emit({ type: "sdk", sessionId: this.sessionId, message: this.userMessage(entry.uuid, entry.text, entry.images, entry.origin) });
    },
    changed: (items) => this.emit({ type: "queue", sessionId: this.sessionId, items })
  });
  public readonly shell: ShellRunner;

  constructor(private readonly options: AgentSessionOptions) {
    this.sessionId = options.sessionId ?? randomUUID();
    this.meta = {
      sessionId: this.sessionId,
      cwd: options.cwd,
      title: options.title,
      status: "starting",
      statusSince: Date.now(),
      model: options.model ?? "default",
      textOnly: options.textOnly,
      effort: options.effort,
      permissionMode: options.permissionMode,
      chrome: options.chrome,
      color: options.color,
      models: []
    };
    this.shell = new ShellRunner({
      cwd: options.cwd,
      respond: () => respondsToShell(options.cwd),
      deliver: (text) => this.send(text),
      changed: (runs) => this.emit({ type: "shells", sessionId: this.sessionId, runs })
    });
  }

  public onMessage(listener: (message: HostMessage) => void): { dispose(): void } {
    this.emitter.on("message", listener);
    return { dispose: () => this.emitter.off("message", listener) };
  }

  private emit(message: HostMessage): void {
    this.emitter.emit("message", message);
  }

  public state(): SessionState {
    return {
      meta: this.meta,
      processStartedAt: this.processStartedAt,
      sessionCrons: this.sessionCrons,
      claudePath: this.claudePath,
      additionalDirectories: this.additionalDirectories,
      runningBackgroundTasks: this.runningBackgroundTasks,
      stoppable: this.stoppable,
      pendingRequests: this.pendingRequests(),
      queued: this.queued(),
      lastTurnFiles: this.lastTurnFiles(),
      shellRuns: this.shell.items(),
      hasQuery: Boolean(this.q)
    };
  }

  public start(resumeAt?: string): void {
    if (this.q) {
      return;
    }
    this.backgroundTasks = 0;
    this.clearResultDue();
    this.openTurns = 0;
    this.processStartedAt = Date.now();
    // A chat killed during its first turn has a transcript but no result yet; starting it as new fails "already in use".
    this.options.resume ||= hasTranscript(this.sessionId);
    const { cwd, resume, claudePath, model, effort, permissionMode, log } = this.options;
    const membership = projectOfSession(this.sessionId);
    if (membership) {
      this.options.additionalDirectories = uniquePaths([...this.options.additionalDirectories, ...membership.project.folders, notesDir(membership.project.id)]);
    }
    const { additionalDirectories } = this.options;
    const append = [
      membership && projectPrompt(membership.project, membership.role, readInstructions(membership.project.id), readMemoryIndex(membership.project.id), notesDir(membership.project.id)),
      this.options.preferWidgets && PREFER_WIDGETS_PROMPT
    ].filter(Boolean).join("\n\n");
    this.q = query({
      prompt: this.input,
      options: {
        cwd,
        additionalDirectories,
        resume: resume ? this.sessionId : undefined,
        resumeSessionAt: resumeAt,
        // Without snapshot: false a resume keeps the prompt recorded at first use: the conversation would miss edits, a moved thread the project.
        systemPrompt: append ? { type: "preset", preset: "claude_code", append, snapshot: membership?.role === "conversation" || (membership?.role === "thread" && readThread(membership.project.id, this.sessionId)?.moved) ? false : undefined } : undefined,
        enableFileCheckpointing: true,
        sessionId: resume ? undefined : this.sessionId,
        model,
        effort,
        permissionMode,
        pathToClaudeCodeExecutable: claudePath,
        extraArgs: chromeArgs(this.options.chrome),
        // SDK sessions leave the to-do tools off; the transcript's to-do card needs them.
        // Under the SDK's default "sdk-ts" entrypoint the CLI turns the Artifact tools off; the to-do tools are off by default too.
        env: { ...this.options.env, ARGUS_CHAT_SESSION: this.sessionId, CLAUDE_CODE_ENTRYPOINT: "claude-vscode", CLAUDE_CODE_ENABLE_TODO_TOOLS: "1", CLAUDE_CODE_ENABLE_TASKS: "1", CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" },
        mcpServers: { argus: this.argusTools(membership?.role === "conversation") },
        includePartialMessages: true,
        hooks: { Stop: [{ hooks: [async (input) => {
          this.sessionCrons = (input as StopHookInput).session_crons ?? this.sessionCrons;
          this.options.refreshPanel("loops");
          return {};
        }] }] },
        // The widget is sandboxed away from the chat, files and network, so there's nothing to approve.
        // Notes are the project's shared memory, so writing one in default mode doesn't ask either.
        canUseTool: (toolName, input, { signal, suggestions, decisionReason, blockedPath, toolUseID }) =>
          toolName === SHOW_HTML_TOOL || toolName === UPDATE_HTML_TOOL || PROJECT_TOOLS.has(toolName) || (membership && EDIT_TOOLS.has(toolName) && typeof input.file_path === "string" && isProjectNote(membership.project.id, input.file_path)) ? Promise.resolve({ behavior: "allow", updatedInput: input }) : this.ask({ toolName, input, suggestions, decisionReason, blockedPath, toolUseId: toolUseID, signal }),
        stderr: (data) => log(`[${this.sessionId}] ${data.trimEnd()}`)
      }
    });
    void this.pump(this.q);
    void this.loadModels(this.q);
    void this.loadCommands(this.q);
    void this.loadMcpIssues(this.q);
    void this.loadCacheTtl(this.q);
    if (this.options.remoteControlAtStartup) {
      this.setRemoteControl(true).catch((error) => log(`remote control ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  private argusTools(projectConversation: boolean) {
    const newAgent = tool(
      "new_agent",
      "Start another Argus chat agent with a first message. Use only when the user asks for another Argus agent. inThisChat true (they say \"in this chat\") adds it to this chat's side-by-side grid; false opens it in its own tab. Pass cwd only to start it somewhere else, e.g. a git worktree you created for it when the user wants it isolated. Pass model or effort only when the user asks for them; otherwise the new agent uses the user's defaults.",
      {
        prompt: z.string().min(1).describe("The new agent's first message: the whole task, since it can't see this chat."),
        inThisChat: z.boolean(),
        cwd: z.string().optional().describe("Folder to start in; defaults to this chat's folder."),
        model: z.string().min(1).optional().describe("Model alias or ID, e.g. opus, sonnet or haiku, or a full model ID."),
        effort: z.enum(EFFORT_LEVELS).optional()
      },
      async ({ prompt, inThisChat, cwd, model, effort }) => {
        const folder = path.resolve(this.options.cwd, cwd ?? ".");
        const text = !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()
          ? `No folder at ${folder}.`
          : this.options.newAgent({ prompt, inThisChat, cwd: folder, model, effort })
            ? `Argus is starting the agent in ${folder}${inThisChat ? ", in this chat's grid" : ", in its own tab"}.`
            : "No Argus window has this chat open, so it can't start an agent.";
        return { content: [{ type: "text", text }] };
      }
    );
    const showHtml = tool(
      "show_html",
      `Show a small interactive HTML/JS widget (a calculator, slider, form or chart) as a card in this chat. ${this.options.preferWidgets ? "" : "Use it only when interacting helps the user more than text, a table or a mermaid diagram. "}The widget runs in a sandboxed frame with no access to the chat, files or network: fetch/XHR are blocked, and scripts must be inline or load from ${WIDGET_SCRIPT_HOSTS.join(" or ")} (pin a version). Images must be data: URLs. Inline on* attributes like onclick="..." are blocked, so attach handlers with addEventListener in a <script>. argus.send(text) puts text in the user's message box for them to send, replacing what's there; argus.send(text, { append: true }) adds it on a new line instead, so a widget can build up a message over several clicks. The body already uses the chat theme's font and colours. Use the theme's --vscode-* CSS variables for every colour, never hard-coded ones, so the widget reads in light and dark themes: e.g. --vscode-button-background/-foreground, --vscode-input-background/-foreground/-border, --vscode-panel-border, --vscode-descriptionForeground, --vscode-errorForeground. Links already use --vscode-textLink-foreground and open in the user's browser; a href="#id" link scrolls to that element instead, so a long widget can have a jump bar or contents. The card shows up to maxHeight px tall (default ${MAX_WIDGET_HEIGHT}) and scrolls past that. Give it an id to change it later: show_html again with the same id redraws that card in place, and update_html sends it data without a redraw. The user can open the card full screen.`,
      {
        title: z.string().min(1).describe("Short name shown on the card."),
        html: z.string().min(1).describe("An HTML fragment or a full document."),
        id: z.string().min(1).optional().describe("Name for this card, so a later show_html or update_html with the same id changes it instead of adding a new card."),
        maxHeight: z.number().int().min(120).optional().describe(`How tall the card can grow, in px, before it scrolls. Defaults to ${MAX_WIDGET_HEIGHT}. Raise it for a long report the user reads top to bottom, so it doesn't scroll inside the chat.`)
      },
      async () => ({ content: [{ type: "text", text: "Shown in the chat." }] }),
      { alwaysLoad: this.options.preferWidgets }
    );
    const { threads } = this.options;
    const projectTools = projectConversation && threads ? [
      tool(
        "start_thread",
        "Start a thread: a separate Argus chat that works on one new task for this project; use one thread per unrelated task, and message_thread for a follow-up to a task a thread already has. A thread can't see this conversation, so the prompt must hold the whole task. It already has the project's instructions and notes. Pass folder only to run it in one of the project's folders other than the first; pass model or effort only when the user asks for them.",
        {
          title: z.string().min(1).describe("Short name for the thread."),
          prompt: z.string().min(1).describe("The thread's first message: the whole task."),
          folder: z.string().optional().describe("One of the project's folders; defaults to the first."),
          model: z.string().min(1).optional().describe("Model alias or ID, e.g. opus, sonnet or haiku, or a full model ID."),
          effort: z.enum(EFFORT_LEVELS).optional()
        },
        async (request) => ({ content: [{ type: "text", text: await threads.start(request) }] })
      ),
      tool("list_threads", "List this project's threads with their id, title, state and last message. Use it to find the thread that owns a task before messaging it, or to read a thread's state.", {}, async () => ({ content: [{ type: "text", text: await threads.list() }] })),
      tool(
        "message_thread",
        "Send a follow-up to a thread that already owns the work, rather than starting a new thread for it. A thread reports its last message back to you when a turn you started ends. A thread waiting on an approval or a question can only be unblocked by the user, who answers it in the thread or in its card in this chat. Use the id from list_threads or start_thread.",
        { threadId: z.string().min(1), text: z.string().min(1) },
        async ({ threadId, text }) => ({ content: [{ type: "text", text: await threads.message(threadId, text) }] })
      ),
      tool(
        "update_setup",
        "Change the project's setup: add folders and replace the project instructions. The user sees each change in a card in this chat and picks which to apply, so call it once with everything you recommend, after you have explained why. Pass instructions only to change them, as the complete new text.",
        {
          folders: z.array(z.string().min(1)).optional().describe("Absolute paths of folders to add to the project."),
          instructions: z.string().optional().describe("The complete new instructions.md text, not a diff.")
        },
        // It asks here, not through canUseTool, so the user confirms in every permission mode.
        async (input, extra) => {
          const project = projectOfSession(this.sessionId)?.project;
          if (!project) {
            return { content: [{ type: "text", text: "This chat isn't in a project any more." }] };
          }
          const result = await this.ask({ toolName: UPDATE_SETUP_TOOL, input, signal: (extra as { signal: AbortSignal }).signal });
          const text = result.behavior === "allow" ? applySetup(project.id, (result.updatedInput ?? {}) as SetupChange) : result.message;
          return { content: [{ type: "text", text }] };
        }
      )
    ] : [];
    const updateHtml = tool(
      "update_html",
      "Send data to a widget shown earlier with show_html and an id, e.g. to move a status card on as work goes. The widget gets it with argus.onUpdate(fn); on a chat reload every earlier update is passed to fn again in order, so draw from the data rather than adding to the page. show_html with the same id clears the updates.",
      {
        id: z.string().min(1).describe("The id the widget was shown with."),
        data: z.any().describe("Any JSON value; passed to the widget's argus.onUpdate handlers.")
      },
      async () => ({ content: [{ type: "text", text: "Sent to the widget." }] }),
      { alwaysLoad: this.options.preferWidgets }
    );
    return createSdkMcpServer({ name: "argus", tools: [newAgent, showHtml, updateHtml, ...projectTools] });
  }

  // Session-only loops as of the last finished turn; undefined until the first one ends.
  public sessionCrons?: SessionCronSummary[];

  public get claudePath(): string | undefined {
    return this.options.claudePath;
  }

  public get additionalDirectories(): string[] {
    return [...this.options.additionalDirectories];
  }

  public get busy(): boolean {
    return this.meta.status === "working" || this.meta.status === "needs-you";
  }

  public get runningBackgroundTasks(): number {
    return this.backgroundTasks;
  }

  // Returns the claude.ai link while on. The session shows there under its Argus title.
  public async setRemoteControl(enabled: boolean): Promise<string | undefined> {
    this.start();
    const q = this.q as RemoteControlQuery | undefined;
    if (!q?.enableRemoteControl) {
      throw new Error("This version of Claude Code can't start Remote Control from an SDK session. Update Claude Code.");
    }
    const response = await q.enableRemoteControl(enabled, enabled ? this.meta.title : undefined);
    const url = enabled ? response?.session_url : undefined;
    this.update({ remoteControlUrl: url });
    return url;
  }

  public async chromeBrowsers(): Promise<{ id: string; name: string; platform?: string; current: boolean }[]> {
    const q = this.q as RemoteControlQuery | undefined;
    const response = await q?.getChromeBrowsers?.();
    return (response?.browsers ?? []).map((browser) => ({ id: browser.device_id, name: browser.name, platform: browser.os_platform, current: Boolean(browser.current) }));
  }

  public async selectChromeBrowser(id: string): Promise<void> {
    await (this.q as RemoteControlQuery | undefined)?.selectChromeBrowser?.(id);
  }

  // Claude in Chrome is a start-up flag, so changing it restarts the process on the same session.
  public setChrome(enabled: boolean): void {
    this.options.chrome = enabled;
    this.update({ chrome: enabled });
    this.relaunch();
  }

  public addDirectory(folder: string): void {
    if (!this.options.additionalDirectories.includes(folder)) {
      this.options.additionalDirectories.push(folder);
      this.relaunch();
    }
  }

  public get activeQuery(): Query | undefined {
    return this.q;
  }

  public history(): Promise<SDKMessage[]> {
    if (!this.options.resume) {
      return Promise.resolve([]);
    }
    this.historyLoaded ??= this.loadHistory().catch((error) => {
      this.options.log(`history ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    });
    return this.historyLoaded;
  }

  // upTo leaves out what comes after that message, which a rewind has just dropped.
  private async loadHistory(upTo?: string): Promise<SDKMessage[]> {
    const [chain, lines] = await Promise.all([getSessionMessages(this.sessionId, { dir: this.options.cwd }), readTranscript(this.sessionId).catch(() => [])]);
    if (!this.historyRead) {
      this.historyRead = true;
      this.restoreLastResponse(chain as unknown as { type: string; parent_tool_use_id?: string | null; timestamp?: string }[]);
    }
    const messages = upTo === undefined ? chain : chain.slice(0, chain.findIndex((entry) => entry.uuid === upTo) + 1);
    return savedHistory(messages, lines) as unknown as SDKMessage[];
  }

  // The messages from before a compaction; `before` comes from the last call, or from the divider in history().
  public earlierHistory(before: string): Promise<EarlierMessages> {
    return earlierMessages(this.sessionId, before);
  }

  public lastTurnFiles(): string[] {
    return [...this.turnFiles];
  }

  public pendingRequests(): PermissionRequest[] {
    return [...this.pending.values()].map((entry) => entry.request);
  }

  public send(prompt: string, images: { mediaType: string; data: string }[] = [], origin?: SDKMessageOrigin, report = false): void {
    const held = origin && origin.kind !== "human" ? undefined : this.shell.takeHeld();
    const text = [held, prompt].filter(Boolean).join("\n\n");
    this.start();
    if (this.meta.status === "working" || this.meta.status === "needs-you") {
      this.queue.add(text, images, origin, report);
      return;
    }
    this.beginTurn(report);
    this.turnFiles = new Set();
    const message = this.userMessage(randomUUID(), text, images, origin);
    this.input.push(message);
    // The SDK doesn't echo prompts back, so the transcript gets them from here.
    this.emit({ type: "sdk", sessionId: this.sessionId, message });
    this.setStatus("working");
  }

  private beginTurn(report = false): void {
    this.reportTurn ||= report;
    this.turnReply = undefined;
  }

  public queued(): QueuedMessage[] {
    return this.queue.items();
  }

  public queueAction(id: string, action: QueueAction, text?: string): void {
    this.queue.act(id, action, text);
  }

  private userMessage(uuid: string, text: string, images: { mediaType: string; data: string }[], origin: SDKMessageOrigin = { kind: "human" }): SDKUserMessage {
    const content = [
      ...images.map((image) => ({ type: "image" as const, source: { type: "base64" as const, media_type: image.mediaType, data: image.data } })),
      { type: "text" as const, text }
    ];
    return {
      type: "user",
      uuid,
      session_id: this.sessionId,
      message: { role: "user", content: images.length > 0 ? content : text },
      parent_tool_use_id: null,
      origin
    } as SDKUserMessage;
  }

  // cancelAsyncMessage and command_lifecycle exist in the SDK runtime but not in sdk.d.ts.
  private async cancelQueued(uuid: string): Promise<boolean> {
    try {
      const q = this.q as (Query & { cancelAsyncMessage?(uuid: string): Promise<boolean> }) | undefined;
      return (await q?.cancelAsyncMessage?.(uuid)) === true;
    } catch {
      return false;
    }
  }

  private trackLifecycle(message: SDKMessage): boolean {
    const event = message as unknown as { type: string; command_uuid?: string; state?: string };
    if (event.type !== "command_lifecycle") {
      return false;
    }
    if (event.command_uuid && event.state) {
      this.queue.onLifecycle(event.command_uuid, event.state);
    }
    // After an interrupt the CLI sends "running" before the stopped turn's result, so a queued message starts unannounced.
    if (event.state === "started") {
      this.openTurns++;
      this.setStatus(this.pending.size > 0 ? "needs-you" : "working");
    }
    return true;
  }

  public async interrupt(): Promise<void> {
    await this.q?.interrupt();
  }

  public async setModel(model: string): Promise<void> {
    this.start();
    await this.q?.setModel(model);
    this.update({ model });
    this.saveThread({ model });
  }

  public async setEffort(effort: EffortLevel): Promise<void> {
    this.start();
    await this.q?.applyFlagSettings({ effortLevel: effort });
    this.update({ effort });
    this.saveThread({ effort });
  }

  // Saved through the CLI's own settings writer, the same way /effort does. Settings files have no "max" level.
  public async saveEffortDefault(effort: EffortLevel): Promise<void> {
    if (effort !== "max") {
      await this.q?.updateSettings("userSettings", { effortLevel: effort });
    }
  }

  public setColor(color: string | undefined): void {
    this.update({ color });
  }

  // `/effort auto` is text the SDK has no setter for, so the shown level is cleared rather than left stale.
  public clearEffort(): void {
    this.update({ effort: undefined });
    this.saveThread({ effort: undefined });
  }

  public async initInfo(): Promise<{ outputStyle: string; outputStyles: string[] }> {
    this.start();
    const init = await this.q?.initializationResult();
    return { outputStyle: init?.output_style ?? "", outputStyles: init?.available_output_styles ?? [] };
  }

  public async settings(): Promise<SessionSettings> {
    this.start();
    const response = await (this.q as RemoteControlQuery | undefined)?.getSettings?.();
    return { effective: response?.effective ?? {}, ...response?.applied };
  }

  public async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.start();
    await this.q?.setPermissionMode(mode);
    this.update({ permissionMode: mode });
  }

  public async stopTask(taskId: string): Promise<void> {
    await this.q?.stopTask(taskId);
  }

  public async rewindFiles(userMessageId: string, dryRun: boolean): Promise<RewindFilesResult> {
    this.start();
    return this.q!.rewindFiles(userMessageId, { dryRun });
  }

  // Restarts the CLI on the same session with the current options. Remote Control comes back on if it was on.
  public relaunch(claudePath?: string): void {
    if (claudePath) {
      this.options.claudePath = claudePath;
    }
    const remote = Boolean(this.meta.remoteControlUrl);
    this.stopProcess(true);
    this.historyLoaded = undefined;
    this.start();
    this.restoreRemoteControl(remote);
  }

  // start() already turns it on when remoteControlAtStartup is set.
  private restoreRemoteControl(wasOn: boolean): void {
    if (wasOn && !this.options.remoteControlAtStartup) {
      this.setRemoteControl(true).catch((error) => this.options.log(`remote control ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  private stopProcess(keepOwed = false): void {
    const old = this.q;
    this.q = undefined;
    this.input.close();
    this.input = new InputQueue();
    old?.close();
    const owed = this.queue.clear();
    this.reportTurn ||= keepOwed && owed;
    this.lastMessage = undefined;
    this.update({ remoteControlUrl: undefined });
  }

  // Restarts the CLI on the same session, resumed only up to `at`; the SDK has no in-place truncate.
  public async truncateTo(at: string, userMessageId: string, text: string): Promise<void> {
    const remote = Boolean(this.meta.remoteControlUrl);
    this.stopProcess();
    this.options.resume = true;
    this.historyLoaded = this.loadHistory(at).catch(() => []);
    this.start(at);
    this.restoreRemoteControl(remote);
    this.emit({ type: "rewound", sessionId: this.sessionId, userMessageId, text });
    this.setStatus("idle");
  }

  public respond(id: string, decision: PermissionDecision): void {
    const entry = this.pending.get(id);
    if (!entry) {
      return;
    }
    this.pending.delete(id);
    entry.resolve(
      decision.behavior === "allow"
        ? {
            behavior: "allow",
            updatedInput: decision.updatedInput ?? entry.request.input,
            updatedPermissions: decision.always ? entry.suggestions : undefined
          }
        : { behavior: "deny", message: decision.message }
    );
    this.emit({ type: "permissionResolved", sessionId: this.sessionId, id });
    this.setStatus(this.pending.size > 0 ? "needs-you" : "working");
  }

  public rename(title: string): void {
    this.update({ title });
    this.saveThread({ title });
  }

  // A project thread's file keeps what a resume needs after the daemon closes the session.
  private saveThread(fields: { title?: string; model?: string; effort?: string }): void {
    const membership = projectOfSession(this.sessionId);
    if (membership?.role === "thread") {
      addThread(membership.project.id, this.sessionId, { ...readThread(membership.project.id, this.sessionId), ...fields });
    }
  }

  // Other agents address a session by its Claude Code name, so keep it equal to the Argus title.
  // A /rename message would run as a turn, and its output would read as the chat's reply.
  public async syncName(name: string): Promise<void> {
    // renameSession exists in the SDK runtime but not in sdk.d.ts.
    const q = this.q as (Query & { renameSession(title: string, sessionId: string, source: "host"): Promise<void> }) | undefined;
    if (!q || name === this.sentName) {
      return;
    }
    this.sentName = name;
    try {
      await q.renameSession(name, this.sessionId, "host");
    } catch (error) {
      this.options.log(`rename ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  public dispose(): void {
    for (const id of [...this.pending.keys()]) {
      this.respond(id, { behavior: "deny", message: "The chat was closed." });
    }
    this.input.close();
    this.q?.close();
    this.shell.dispose();
    this.emitter.removeAllListeners();
  }

  private ask(args: {
    toolName: string;
    input: Record<string, unknown>;
    suggestions?: PermissionUpdate[];
    decisionReason?: string;
    blockedPath?: string;
    toolUseId?: string;
    signal: AbortSignal;
  }): Promise<PermissionResult> {
    const request: PermissionRequest = {
      id: randomUUID(),
      toolName: args.toolName,
      toolUseId: args.toolUseId,
      input: args.input,
      decisionReason: args.decisionReason,
      blockedPath: args.blockedPath,
      alwaysLabel: alwaysLabel(args.suggestions),
      createdAt: Date.now()
    };
    return new Promise((resolve) => {
      this.pending.set(request.id, { request, suggestions: args.suggestions, resolve });
      args.signal.addEventListener("abort", () => {
        if (this.pending.delete(request.id)) {
          resolve({ behavior: "deny", message: "Cancelled." });
          this.emit({ type: "permissionResolved", sessionId: this.sessionId, id: request.id });
        }
      });
      this.emit({ type: "permission", sessionId: this.sessionId, request });
      this.setStatus("needs-you");
    });
  }

  private async pump(q: Query): Promise<void> {
    try {
      for await (const message of q) {
        if (q !== this.q) {
          return;
        }
        if (this.trackLifecycle(message)) {
          continue;
        }
        this.track(message);
        this.emit({ type: "sdk", sessionId: this.sessionId, message });
      }
      if (q === this.q) {
        this.retire();
        this.setStatus("ended");
      }
    } catch (error) {
      if (q !== this.q) {
        return;
      }
      const text = error instanceof Error ? error.message : String(error);
      this.options.log(`session ${this.sessionId}: ${text}`);
      this.update({ error: text });
      this.retire();
      this.setStatus("error");
    }
  }

  // The process is gone: drop it and its input so the next message starts a new one.
  private retire(): void {
    this.q = undefined;
    this.input.close();
    this.input = new InputQueue();
    this.reportTurn ||= this.queue.clear();
    this.openTurns = 0;
    this.backgroundTasks = 0;
    this.update({ remoteControlUrl: undefined });
  }

  private track(message: SDKMessage): void {
    if (message.type === "assistant") {
      this.trackSignIn(message.error, message.message.model);
      this.trackEdits(message.message.content);
      this.markResponse(message.parent_tool_use_id);
      const text = message.parent_tool_use_id ? "" : textOf(message.message.content);
      this.lastMessage = text || this.lastMessage;
      this.turnReply = text || this.turnReply;
    } else if (message.type === "system" && message.subtype === "init") {
      // Every turn starts with one. The CLI doesn't announce "running" again for a turn that reads a sub-agent's result.
      this.clearResultDue();
      this.setStatus(this.pending.size > 0 ? "needs-you" : "working");
      this.update({ model: this.modelValue(message.model), permissionMode: message.permissionMode });
    } else if (message.type === "system" && message.subtype === "compact_boundary") {
      // The saved line has the time; the live message doesn't.
      Object.assign(message, { timestamp: new Date().toISOString() });
    } else if (message.type === "system" && message.subtype === "commands_changed") {
      this.setCommands(message.commands);
    } else if (message.type === "system" && message.subtype === "background_tasks_changed") {
      this.setBackgroundTasks(message.tasks.filter((task) => !task.ambient).length);
    } else if (message.type === "system" && message.subtype === "session_state_changed") {
      const status: ChatStatus = message.state === "running" ? "working" : message.state === "requires_action" ? "needs-you" : "idle";
      this.setStatus(this.pending.size > 0 ? "needs-you" : status);
      // A queued message folded into a running turn starts twice but ends in one result.
      if (message.state === "idle" && this.openTurns > 0) {
        this.openTurns = 0;
        this.heldTurnEnded = true;
        this.update({});
        this.heldTurnEnded = false;
      }
    } else if (message.type === "result") {
      // The cached transcript stops at first load; a tab opened later must read the turns since.
      this.historyLoaded = undefined;
      this.options.resume = true;
      this.markResponse(null);
      this.openTurns = Math.max(0, this.openTurns - 1);
      this.queue.turnEnded();
      this.setStatus(this.pending.size > 0 ? "needs-you" : "idle");
      void this.loadContext();
      if (this.q) {
        void this.loadMcpIssues(this.q);
      }
    }
  }

  private setBackgroundTasks(count: number): void {
    if (count === 0 && this.backgroundTasks > 0) {
      this.clearResultDue();
      this.resultDue = setTimeout(() => {
        this.resultDue = undefined;
        this.update({});
      }, RESULT_TURN_MS).unref();
    }
    this.backgroundTasks = count;
  }

  private clearResultDue(): void {
    clearTimeout(this.resultDue);
    this.resultDue = undefined;
  }

  // The CLI reports a failed sign-in as a synthetic assistant message. Any real reply means it works again, e.g. after
  // the user signed in somewhere else.
  private trackSignIn(error: string | undefined, model: string): void {
    if (error === "authentication_failed") {
      this.update({ signInNeeded: true });
    } else if (this.meta.signInNeeded && !error && model !== "<synthetic>") {
      this.signedIn();
    }
  }

  public signedIn(): void {
    if (this.meta.signInNeeded) {
      this.update({ signInNeeded: undefined });
    }
  }

  public needsSignIn(): void {
    if (!this.meta.signInNeeded) {
      this.update({ signInNeeded: true });
    }
  }

  // Flags the chat when a control request failed for want of a sign-in, e.g. picking a model after the login expired.
  public noteError(error: unknown): void {
    if (isSignInError(error instanceof Error ? error.message : String(error))) {
      this.needsSignIn();
    }
  }

  // After a sign-in: the process read its model list and account while signed out, so an idle one restarts to read
  // them again. A busy one, or one with background tasks, keeps going and just stops offering to sign in.
  public reloadAfterSignIn(): void {
    this.signedIn();
    if (this.q && this.stoppable) {
      this.relaunch();
    }
  }

  private trackEdits(content: unknown): void {
    for (const block of Array.isArray(content) ? (content as { type: string; name?: string; input?: Record<string, unknown> }[]) : []) {
      const file = block.type === "tool_use" && EDIT_TOOLS.has(block.name ?? "") ? (block.input?.file_path ?? block.input?.notebook_path) : undefined;
      if (typeof file === "string") {
        this.turnFiles.add(path.resolve(this.options.cwd, file));
      }
    }
  }

  private async loadCommands(q: Query): Promise<void> {
    try {
      this.setCommands(await q.supportedCommands());
    } catch (error) {
      this.options.log(`commands ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private setCommands(commands: SlashCommand[]): void {
    this.update({ commands: withLocalCommands(commands.map(({ name, description, argumentHint }) => ({ name, description, argumentHint }))) });
  }

  private async loadMcpIssues(q: Query): Promise<void> {
    try {
      this.setMcpServers(toMcpServers(await q.mcpServerStatus()));
    } catch (error) {
      this.options.log(`mcp status ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  public setMcpServers(servers: readonly { status: McpStatus }[]): void {
    const mcpIssues = countMcpIssues(servers);
    if (mcpIssues !== (this.meta.mcpIssues ?? 0)) {
      this.update({ mcpIssues });
    }
  }

  private async loadModels(q: Query): Promise<void> {
    try {
      const models = await q.supportedModels();
      // init reports the full model id ("claude-haiku-5-5"); the picker lists aliases ("haiku").
      for (const model of models) {
        if (model.resolvedModel && model.value !== "default" && !this.aliases.has(model.resolvedModel)) {
          this.aliases.set(model.resolvedModel, model.value);
        }
      }
      const current = this.meta.model && this.modelValue(this.meta.model);
      const hidden = new Set(this.options.hiddenModels.map((name) => name.trim().toLowerCase()));
      // The chat's own model stays listed even when hidden, so the picker never goes blank.
      const shown = models.filter((model) => model.value === current || ![model.value, model.displayName, model.resolvedModel].some((name) => name && hidden.has(name.toLowerCase())));
      this.update({
        models: shown.map((model) => ({ value: model.value, displayName: model.displayName, efforts: model.supportedEffortLevels ?? [] })),
        model: current
      });
      if (this.meta.status === "starting") {
        this.setStatus("idle");
      }
    } catch (error) {
      this.options.log(`models ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
      this.noteError(error);
    }
  }

  // A reopened chat has no live reply yet, so the cache countdown starts from the transcript's last reply.
  private restoreLastResponse(messages: { type: string; parent_tool_use_id?: string | null; timestamp?: string }[]): void {
    const last = [...messages].reverse().find((message) => message.type === "assistant" && !message.parent_tool_use_id && message.timestamp);
    const at = last?.timestamp ? Date.parse(last.timestamp) : NaN;
    if (!Number.isNaN(at) && (this.meta.lastResponseAt ?? 0) < at) {
      this.update({ lastResponseAt: at });
    }
  }

  private markResponse(parentToolUseId: string | null): void {
    if (!parentToolUseId) {
      this.update({ lastResponseAt: Date.now() });
    }
  }

  private async loadCacheTtl(q: Query): Promise<void> {
    try {
      const account = await q.accountInfo();
      // Signed out, or the sign-in expired and the CLI couldn't refresh it as it started: say so now rather than when
      // the first message fails.
      if (signedOut(account)) {
        this.needsSignIn();
      }
      const subscription = Boolean(account.subscriptionType) && (account.apiProvider ?? "firstParty") === "firstParty";
      this.update({ cacheTtlMs: configuredCacheTtl(this.options.cwd) ?? (subscription ? ONE_HOUR : FIVE_MINUTES) });
    } catch (error) {
      this.options.log(`account ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
      this.noteError(error);
    }
  }

  private modelValue(model: string): string {
    return this.aliases.get(model) ?? model;
  }

  private async loadContext(): Promise<void> {
    try {
      const usage = await this.q?.getContextUsage({ detail: "summary" });
      if (usage) {
        this.update({ contextTokens: usage.totalTokens, contextMax: usage.maxTokens });
      }
    } catch {
      // Older CLIs don't answer this; the header just hides the meter.
    }
  }

  // Background agents live in the CLI process, so stopping it while one runs kills the agent.
  public get stoppable(): boolean {
    const { status } = this.meta;
    return status === "ended" || status === "error" || (status === "idle" && this.backgroundTasks === 0 && !this.resultDue);
  }

  private setStatus(status: ChatStatus): void {
    if (status !== this.meta.status) {
      this.update({ status, statusSince: Date.now() });
    }
  }

  private update(patch: Partial<ChatMeta>): void {
    this.meta = { ...this.meta, ...patch };
    this.emit({ type: "meta", meta: this.meta });
  }
}
