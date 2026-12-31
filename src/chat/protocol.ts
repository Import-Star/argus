import type { EffortLevel, PermissionMode, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Panel, PanelKind } from "./panels";
import type { SearchResult } from "../services/search";
import type { BackgroundAgent } from "../types";
import type { CodeColors } from "./themeColors";

export type { EffortLevel, PermissionMode, SDKMessage };

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly EffortLevel[];

// The modes the chat's permission picker offers.
export const PERMISSION_MODE_CHOICES: { value: PermissionMode; label: string }[] = [
  { value: "default", label: "Ask before edits" },
  { value: "acceptEdits", label: "Accept edits" },
  { value: "plan", label: "Plan" },
  { value: "auto", label: "Auto" }
];

// Starts every review-comments prompt, so the transcript can show it as one short line.
export const REVIEW_PROMPT_START = "Review comments on your changes.";

// Starts every thread report the project conversation receives, so the transcript can show it as one short line.
export const THREAD_REPORT_START = "Report from thread";

export const threadReportText = (title: string, body: string) => `${THREAD_REPORT_START} "${title}":\n\n${body}`;

export const SHOW_HTML_TOOL = "mcp__argus__show_html";
export const UPDATE_SETUP_TOOL = "mcp__argus__update_setup";
export const UPDATE_HTML_TOOL = "mcp__argus__update_html";
export const WIDGET_SCRIPT_HOSTS = ["https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://unpkg.com", "https://cdn.tailwindcss.com"];
export const MAX_WIDGET_HEIGHT = 600;

export type ChatStatus = "starting" | "idle" | "working" | "needs-you" | "ended" | "error";

export interface ModelOption {
  value: string;
  displayName: string;
  efforts: EffortLevel[];
}

export interface SlashItem {
  name: string;
  description: string;
  argumentHint: string;
}

export interface ChatMeta {
  sessionId: string;
  cwd: string;
  title?: string;
  branch?: string;
  status: ChatStatus;
  statusSince: number;
  model?: string;
  effort?: EffortLevel;
  permissionMode: PermissionMode;
  models: ModelOption[];
  commands?: SlashItem[];
  contextTokens?: number;
  // Whether this chat opens in Text only: its own last choice, else argus.chat.textOnlyDefault.
  textOnly?: boolean;
  contextMax?: number;
  lastResponseAt?: number;
  cacheTtlMs?: number;
  // Claude in Chrome: whether this chat's process was started with --chrome.
  chrome?: boolean;
  // The chat's accent colour name from /color; unset for the default.
  color?: string;
  // Set while Remote Control is on: the claude.ai link that continues this chat.
  remoteControlUrl?: string;
  // MCP servers that failed or need sign-in, for the header chip.
  mcpIssues?: number;
  // Claude Code's sign-in failed in this chat (expired or revoked), until a real reply comes back or the user signs in.
  signInNeeded?: boolean;
  error?: string;
}

// Board data for one session: what the details pane and the rail show beside the transcript.
export interface CardInfo {
  sessionId: string;
  worktree?: string;
  worktrees: { name: string; path: string; branch?: string }[];
  compose: { name: string; dir: string; running: boolean }[];
  prs: { key: string; title?: string; url: string; state: string; isDraft: boolean; reviewDecision?: string; checks: { name: string; status: string; conclusion?: string }[] }[];
  usedTokens?: number;
  compactions?: number;
  // Background sub-agents, from the meta files Claude Code keeps beside their transcripts.
  agents?: BackgroundAgent[];
  // Sections plugins add to the Details pane.
  plugins?: { key: string; title: string; items: PluginItem[] }[];
}

export type PluginItem =
  | { type: "row"; label: string; value: string; tooltip?: string }
  | { type: "note"; text: string }
  | { type: "select"; id: string; label: string; value: string; options: { value: string; label: string }[] }
  | { type: "button"; id: string; label: string };

// claude.ai plan limits as /usage reports them. Null where plan limits don't apply (API key, Bedrock, Vertex).
export interface PlanUsageWindow {
  key: string;
  label: string;
  percent: number;
  resetsAt?: number;
}

export interface PlanUsage {
  windows: PlanUsageWindow[];
}

// A project thread as the Projects tab and the conversation's Overview draw it.
export interface ProjectThreadRow {
  sessionId: string;
  title: string;
  column: string;
  reason?: "interrupted" | "permission" | "question";
  since: number;
  where: string;
  lastMessage?: string;
  prs: { key: string; url: string; state: string; isDraft: boolean }[];
}

export interface ProjectOverview {
  projectId: string;
  name: string;
  goal: string;
  folders: string[];
  groups: { id: string; label: string; threads: ProjectThreadRow[] }[];
  instructions: { path: string; chars: number; max: number };
  notes: { name: string; path: string }[];
  settings: { conversationModel?: string; threadModel?: string; threadEffort?: string; threadPermissionMode?: PermissionMode; worktrees: boolean; paused: boolean; archived: boolean };
  // Every project the switcher offers: this one and the others that aren't archived.
  projects: { id: string; name: string }[];
}

// What the Projects tab and a conversation's Settings tab can ask for; `id` is the project's.
export type ProjectAction =
  | { type: "newProject" }
  | { type: "openConversation"; id: string }
  | { type: "newChat"; id: string }
  | { type: "editInstructions"; id: string }
  | { type: "openNotes"; id: string }
  | { type: "archiveProject"; id: string; archived: boolean }
  | { type: "saveProject"; id: string; fields: Record<string, unknown> }
  | { type: "setWorktrees"; id: string; on: boolean }
  | { type: "setPaused"; id: string; paused: boolean }
  | { type: "deleteProject"; id: string }
  | { type: "addFolder"; id: string }
  | { type: "removeFolder"; id: string; folder: string };

export interface RailSession {
  sessionId: string;
  title: string;
  // The running session's name, which other agents address it by; unset when it isn't running.
  name?: string;
  column: string;
  activity?: string;
  since: number;
  repo: string;
}

export interface ChatGroupMember {
  sessionId: string;
  title: string;
  status: ChatStatus;
}

// Agents that share one board card. The id is the first session's id.
export interface ChatGroup {
  id: string;
  title: string;
  members: ChatGroupMember[];
}

export interface PermissionRequest {
  id: string;
  toolName: string;
  toolUseId?: string;
  input: Record<string, unknown>;
  decisionReason?: string;
  blockedPath?: string;
  // What "always allow" would remember, e.g. "Bash(yarn workspace:*)". Unset when the SDK offers nothing to remember.
  alwaysLabel?: string;
  createdAt: number;
}

// A prompt a project thread is waiting on, shown as a card in its project conversation.
export interface ThreadPrompt {
  threadId: string;
  title: string;
  request: PermissionRequest;
}

export type PermissionDecision =
  | { behavior: "allow"; always?: boolean; updatedInput?: Record<string, unknown> }
  | { behavior: "deny"; message: string };

// A message sent while Claude is working. `sent` means the CLI already took it, so it can no longer be withdrawn.
export interface QueuedMessage {
  id: string;
  text: string;
  images: number;
  sent: boolean;
}

// A `!` command. "held" means it finished and waits to go to Claude with the next message (respondToBashCommands off).
export interface ShellRun {
  id: string;
  command: string;
  output: string;
  status: "running" | "background" | "held";
  exitCode?: number;
}

export type ChangeScope = "base" | "turn" | "uncommitted" | "session" | "pr";

export interface FileChange {
  path: string;
  added: number;
  removed: number;
  status: string;
}

export interface DiffLine {
  kind: "add" | "del" | "ctx" | "gap";
  oldNo?: number;
  newNo?: number;
  text: string;
  lines?: { oldNo: number; newNo: number; text: string }[];
}

export interface FileDiff {
  path: string;
  lines: DiffLine[];
  markdown?: string;
}

export interface DiffComment {
  id: string;
  path: string;
  line: number;
  side?: "old" | "new";
  code?: string;
  text: string;
}

export type HostMessage =
  | { type: "layout"; view: "single" | "grid"; sessionIds: string[]; groupId?: string }
  | { type: "groups"; groups: ChatGroup[] }
  | { type: "keepAwake"; mode: "off" | "on" | "auto" }
  | { type: "turnUsage"; show: boolean }
  | { type: "codeColors"; colors: CodeColors | null }
  | { type: "meta"; meta: ChatMeta }
  | { type: "card"; card: CardInfo }
  | { type: "rail"; sessions: RailSession[] }
  // Sent only to a project conversation; without an overview once its project is deleted.
  | { type: "overview"; sessionId: string; overview?: ProjectOverview }
  // earlier: set when the host can load older messages, from before a compaction; the chat sends it back to ask.
  | { type: "history"; sessionId: string; messages: SDKMessage[]; earlier?: string }
  // Answers an "earlier" request; a new earlier value means there are more. On an error the same request can be retried.
  | { type: "earlier"; sessionId: string; before: string; messages: SDKMessage[]; earlier?: string; error?: string }
  | { type: "sdk"; sessionId: string; message: SDKMessage }
  | { type: "permission"; sessionId: string; request: PermissionRequest }
  | { type: "permissionResolved"; sessionId: string; id: string }
  // Sent only to a project conversation: every prompt its threads are waiting on now.
  | { type: "threadPrompts"; sessionId: string; prompts: ThreadPrompt[] }
  | { type: "fileSuggestions"; sessionId: string; query: string; files: string[] }
  | { type: "changes"; sessionId: string; scope: ChangeScope; prUrl?: string; worktree?: string; base?: string; files: FileChange[]; error?: string }
  | { type: "fileDiff"; sessionId: string; scope: ChangeScope; prUrl?: string; worktree?: string; diff: FileDiff }
  | { type: "taskOutput"; sessionId: string; taskId: string; output: string }
  | { type: "agentMessages"; sessionId: string; taskId: string; messages: SDKMessage[] }
  | { type: "queue"; sessionId: string; items: QueuedMessage[] }
  | { type: "shells"; sessionId: string; runs: ShellRun[] }
  // Earlier `!` commands in this chat's folder, newest first, for Tab completion.
  | { type: "shellHistory"; sessionId: string; commands: string[] }
  | { type: "usage"; sessionId: string; usage: PlanUsage | null }
  | { type: "openReview"; sessionId: string; scope: ChangeScope; worktree?: string; prUrl?: string }
  | { type: "rewound"; sessionId: string; userMessageId: string; text: string }
  | { type: "draft"; sessionId: string; text: string }
  | { type: "aside"; sessionId: string; askId: string; text: string; status: "streaming" | "done" | "error"; error?: string }
  // refresh: update the panel only if it is already open.
  | { type: "panel"; sessionId: string; panel: Panel; refresh?: boolean }
  | { type: "openPlan"; sessionId: string }
  | { type: "searchShow" }
  | { type: "searchResults"; query: string; results: SearchResult[] }
  | { type: "extension"; id: string; message: unknown };

export type WebviewMessage =
  | { type: "rename"; sessionId: string }
  | { type: "setTextOnly"; sessionId: string; value: boolean }
  | { type: "archive"; sessionId: string }
  | { type: "openWorktree"; sessionId: string; folder: string }
  | { type: "deleteWorktree"; sessionId: string; folder: string }
  | { type: "ready" }
  | { type: "earlier"; sessionId: string; before: string }
  | { type: "send"; sessionId: string; text: string; images?: { mediaType: string; data: string }[] }
  | { type: "interrupt"; sessionId: string }
  | { type: "setModel"; sessionId: string; model: string }
  | { type: "setEffort"; sessionId: string; effort: EffortLevel }
  | { type: "setPermissionMode"; sessionId: string; mode: PermissionMode }
  | { type: "permission"; sessionId: string; id: string; decision: PermissionDecision }
  | { type: "fileSuggestions"; sessionId: string; query: string }
  // A `!` command's path token; answered with fileSuggestions for the same query.
  | { type: "pathSuggestions"; sessionId: string; query: string }
  | { type: "shell"; sessionId: string; id: string; action: "stop" | "background" }
  | { type: "openFile"; sessionId: string; path: string; line?: number; worktree?: string }
  | { type: "openUrl"; url: string }
  | { type: "copy"; text: string }
  | { type: "openSession"; sessionId: string }
  | { type: "threadArchived"; threadId: string; archived: boolean }
  | { type: "projectAction"; action: ProjectAction }
  // Shows a thread beside the project conversation `sessionId`, in its tab; no thread closes the one shown.
  | { type: "showBeside"; sessionId: string; threadId?: string }
  | { type: "newChat" }
  | { type: "addAgent"; sessionId: string }
  | { type: "openGroup"; sessionId: string }
  | { type: "chooseKeepAwake" }
  | { type: "grid"; action: "add" | "remove"; sessionId: string }
  | { type: "changes"; sessionId: string; scope: ChangeScope; files?: string[]; prUrl?: string; worktree?: string }
  | { type: "fileDiff"; sessionId: string; scope: ChangeScope; path: string; files?: string[]; prUrl?: string; worktree?: string }
  | { type: "sendComments"; sessionId: string; comments: DiffComment[] }
  | { type: "taskOutput"; sessionId: string; taskId: string }
  | { type: "agentMessages"; sessionId: string; taskId: string }
  | { type: "usage"; sessionId: string }
  | { type: "stopTask"; sessionId: string; taskId: string }
  | { type: "queue"; sessionId: string; id: string; action: "edit" | "remove" | "up" | "down" | "sendNow"; text?: string }
  | { type: "rewind"; sessionId: string; userMessageId: string; text: string }
  | { type: "fork"; sessionId: string; messageId: string; before?: boolean; draft?: string }
  | { type: "aside"; sessionId: string; askId: string; text: string }
  | { type: "asideClose"; sessionId: string }
  | { type: "pluginAction"; sessionId: string; key: string; itemId: string; value?: string }
  | { type: "panelAction"; sessionId: string; kind: PanelKind; action: string; payload?: unknown }
  | { type: "search"; query: string }
  | { type: "searchOpen"; source: string; id: string }
  | { type: "extension"; id: string; message: unknown };
