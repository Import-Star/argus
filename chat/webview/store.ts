import { useCallback, useEffect, useState } from "preact/hooks";
import type { Panel } from "../../src/chat/panels";
import type { CardInfo, ChangeScope, ChatGroup, ChatMeta, FileChange, FileDiff, HostMessage, PermissionRequest, PlanUsage, ProjectOverview, QueuedMessage, RailSession,SDKMessage, ShellRun, ThreadPrompt, WebviewMessage } from "../../src/chat/protocol";

import type { CodeColors } from "../../src/chat/themeColors";
import { noteArrival } from "./backgroundTasks";
import { EMPTY_REVIEW, shiftBatches, type ReviewState } from "./review";
import { rewindMessages } from "./rewind";

// Where the chat sends its messages: VS Code's webview API in Argus, a server connection in a web app.
export interface ChatHost {
  post(message: WebviewMessage): void;
  // Keeps the layout across a reload, where the host can.
  saveState?(state: unknown): void;
}

let host: ChatHost | undefined;

export function setHost(next: ChatHost): void {
  host = next;
}

export function post(message: WebviewMessage): void {
  host?.post(message);
}

export type SidePane = "details" | "plan" | "review" | "workflow" | "panel";

export interface SessionUi {
  side: SidePane;
  panel?: Panel;
  reviewScope: ChangeScope;
  reviewFile?: string;
  prUrl?: string;
  worktree?: string;
  workflowTaskId?: string;
  agentTaskId?: string;
  agentConversation?: string;
  textOnly?: boolean;
  draft?: string;
  overviewTab?: "threads" | "context" | "settings" | "details";
}

export interface SessionState {
  meta?: ChatMeta;
  card?: CardInfo;
  // Set only on a project conversation.
  overview?: ProjectOverview;
  messages: SDKMessage[];
  // Older messages the host can still load.
  earlier?: { before: string; loading?: boolean; error?: string };
  permissions: PermissionRequest[];
  // A project conversation's: the prompts its threads wait on.
  threadPrompts: ThreadPrompt[];
  fileSuggestions?: { query: string; files: string[] };
  changes?: { scope: ChangeScope; prUrl?: string; worktree?: string; base?: string; files: FileChange[]; error?: string; stale?: string };
  diffs: Record<string, FileDiff>;
  taskOutputs: Record<string, string>;
  agentMessages: Record<string, SDKMessage[]>;
  queue: QueuedMessage[];
  shells: ShellRun[];
  shellHistory: string[];
  usage?: PlanUsage | null;
  review: ReviewState;
  ui: SessionUi;
}

export interface State {
  view: "single" | "grid";
  sessionIds: string[];
  groupId?: string;
  keepAwake: "off" | "on" | "auto";
  // argus.chat.showTurnUsage: whether each reply ends with its turn's tokens and cost.
  showTurnUsage: boolean;
  groups: ChatGroup[];
  rail: RailSession[];
  sessions: Record<string, SessionState>;
}

let state: State = { view: "single", sessionIds: [], keepAwake: "off", showTurnUsage: true, groups: [], rail: [], sessions: {} };
const listeners = new Set<() => void>();

const CODE_COLOR_KEYS = ["plain", "keyword", "control", "function", "type", "string", "number", "comment", "variable", "regexp"] as const;

// Overrides highlight.css's Dark+/Light+ colours with the editor theme's; null puts those back.
function applyCodeColors(colors: CodeColors | null): void {
  for (const key of CODE_COLOR_KEYS) {
    const color = colors?.[key];
    if (color) document.body.style.setProperty(`--hl-${key}`, color);
    else document.body.style.removeProperty(`--hl-${key}`);
  }
}

function emptySession(): SessionState {
  return { messages: [], permissions: [], threadPrompts: [], diffs: {}, taskOutputs: {}, agentMessages: {}, queue: [], shells: [], shellHistory: [], review: EMPTY_REVIEW, ui: { side: "details", reviewScope: "base" } };
}

function set(next: State): void {
  state = next;
  listeners.forEach((listener) => listener());
}

export function getState(): State {
  return state;
}

export function updateSession(sessionId: string, update: (session: SessionState) => SessionState): void {
  set({ ...state, sessions: { ...state.sessions, [sessionId]: update(state.sessions[sessionId] ?? emptySession()) } });
}

export function setUi(sessionId: string, patch: Partial<SessionUi>): void {
  updateSession(sessionId, (session) => ({ ...session, ui: { ...session.ui, ...patch } }));
}

export function loadEarlier(sessionId: string): void {
  const earlier = state.sessions[sessionId]?.earlier;
  if (earlier && !earlier.loading) {
    updateSession(sessionId, (session) => ({ ...session, earlier: { before: earlier.before, loading: true } }));
    post({ type: "earlier", sessionId, before: earlier.before });
  }
}

export function updateReview(sessionId: string, update: (review: ReviewState) => ReviewState): void {
  updateSession(sessionId, (session) => ({ ...session, review: update(session.review) }));
}

export function dispatch(message: HostMessage): void {
  switch (message.type) {
    case "layout":
      host?.saveState?.({ view: message.view, sessionIds: message.sessionIds, groupId: message.groupId });
      set({ ...state, view: message.view, sessionIds: message.sessionIds, groupId: message.groupId });
      return;
    case "keepAwake":
      set({ ...state, keepAwake: message.mode });
      return;
    case "turnUsage":
      set({ ...state, showTurnUsage: message.show });
      return;
    case "codeColors":
      applyCodeColors(message.colors);
      return;
    case "groups":
      set({ ...state, groups: message.groups });
      return;
    case "rail":
      set({ ...state, rail: message.sessions });
      return;
    case "meta":
      updateSession(message.meta.sessionId, (session) => ({ ...session, meta: message.meta }));
      return;
    case "card":
      updateSession(message.card.sessionId, (session) => ({ ...session, card: message.card }));
      return;
    case "overview":
      updateSession(message.sessionId, (session) => ({ ...session, overview: message.overview }));
      return;
    case "history":
      updateSession(message.sessionId, (session) => ({ ...session, messages: message.messages, earlier: message.earlier ? { before: message.earlier } : undefined }));
      return;
    case "earlier":
      updateSession(message.sessionId, (session) => {
        // The chat was reloaded while this was on its way.
        if (session.earlier?.before !== message.before) {
          return session;
        }
        if (message.error) {
          return { ...session, earlier: { before: message.before, error: message.error } };
        }
        // Messages a compaction kept are on both sides of it.
        const loaded = new Set(session.messages.map((entry) => entry.uuid));
        const older = message.messages.filter((entry) => !entry.uuid || !loaded.has(entry.uuid));
        return { ...session, messages: [...older, ...session.messages], review: shiftBatches(session.review, older.length), earlier: message.earlier ? { before: message.earlier } : undefined };
      });
      return;
    case "sdk":
      noteArrival(message.message);
      updateSession(message.sessionId, (session) => ({ ...session, messages: [...session.messages, message.message] }));
      return;
    case "permission":
      updateSession(message.sessionId, (session) => ({
        ...session,
        permissions: [...session.permissions.filter((request) => request.id !== message.request.id), message.request]
      }));
      return;
    case "permissionResolved":
      updateSession(message.sessionId, (session) => ({ ...session, permissions: session.permissions.filter((request) => request.id !== message.id) }));
      return;
    case "threadPrompts":
      updateSession(message.sessionId, (session) => ({ ...session, threadPrompts: message.prompts }));
      return;
    case "fileSuggestions":
      updateSession(message.sessionId, (session) => ({ ...session, fileSuggestions: { query: message.query, files: message.files } }));
      return;
    case "changes":
      updateSession(message.sessionId, (session) => {
        const previous = session.changes;
        // A failed reload keeps the diff it already has, so a network blip doesn't empty the review.
        const keep = message.error && previous && !previous.error && previous.scope === message.scope && previous.prUrl === message.prUrl && previous.worktree === message.worktree;
        return {
          ...session,
          changes: keep
            ? { ...previous, stale: message.error }
            : { scope: message.scope, prUrl: message.prUrl, worktree: message.worktree, base: message.base, files: message.files, error: message.error }
        };
      });
      return;
    case "fileDiff":
      updateSession(message.sessionId, (session) => ({ ...session, diffs: { ...session.diffs, [message.diff.path]: message.diff } }));
      return;
    case "rewound":
      updateSession(message.sessionId, (session) => ({ ...session, messages: rewindMessages(session.messages, message.userMessageId), ui: { ...session.ui, draft: message.text } }));
      return;
    case "draft":
      setUi(message.sessionId, { draft: message.text });
      return;
    case "openReview":
      setUi(message.sessionId, { side: "review", reviewScope: message.scope, worktree: message.worktree, prUrl: message.prUrl, reviewFile: undefined });
      return;
    case "panel": {
      const ui = state.sessions[message.sessionId]?.ui;
      if (!message.refresh || (ui?.side === "panel" && ui.panel?.kind === message.panel.kind)) {
        setUi(message.sessionId, { side: "panel", panel: message.panel });
      }
      return;
    }
    case "openPlan":
      setUi(message.sessionId, { side: "plan" });
      return;
    case "usage":
      updateSession(message.sessionId, (session) => ({ ...session, usage: message.usage }));
      return;
    case "queue":
      updateSession(message.sessionId, (session) => ({ ...session, queue: message.items }));
      return;
    case "shells":
      updateSession(message.sessionId, (session) => ({ ...session, shells: message.runs }));
      return;
    case "shellHistory":
      updateSession(message.sessionId, (session) => ({ ...session, shellHistory: message.commands }));
      return;
    case "taskOutput":
      updateSession(message.sessionId, (session) => ({ ...session, taskOutputs: { ...session.taskOutputs, [message.taskId]: message.output } }));
      return;
    case "agentMessages":
      updateSession(message.sessionId, (session) => ({ ...session, agentMessages: { ...session.agentMessages, [message.taskId]: message.messages } }));
      return;
  }
}

// Pass a stable select (module-level or useCallback): a new function each render re-subscribes every render.
export function useStore<T>(select: (state: State) => T): T {
  const [value, setValue] = useState(() => select(state));
  useEffect(() => {
    const listener = () => setValue(() => select(state));
    listeners.add(listener);
    listener();
    return () => void listeners.delete(listener);
  }, [select]);
  return value;
}

const EMPTY = emptySession();

export function useSession(sessionId: string): SessionState {
  return useStore(useCallback((current: State) => current.sessions[sessionId] ?? EMPTY, [sessionId]));
}
