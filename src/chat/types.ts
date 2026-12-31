import type { NewChatOptions } from "../types";
import type * as vscode from "vscode";
import type { ArgusChatExtension, SessionCard, SessionRecord } from "../types";
import type { ComposeProject } from "../services/composeStacks";
import type { LiveChat } from "../services/sessionColumn";
import type { ChatPluginSection } from "../services/chatDetails";
import type { ModelOption, PermissionDecision, PermissionRequest, PlanUsage, ProjectAction, ProjectOverview } from "./protocol";
import type { SearchRegistry } from "../services/search";
import type { PrActivity } from "../services/prActivity";

export interface ChatDeps {
  getCards(): SessionCard[];
  onDidChangeCards: vscode.Event<unknown>;
  markRead(sessionId: string): void;
  getGroupOf(): Record<string, string>;
  addToGroup(newSessionId: string, existingSessionId: string): void;
  removeFromGroup(sessionId: string): void;
  setLiveChats(provider: (() => LiveChat[]) | undefined): void;
  archive(sessionId: string): Promise<void>;
  openWorktree(folder: string): Promise<void>;
  deleteWorktree(folder: string): Promise<void>;
  rename(sessionId: string): Promise<void>;
  // Plugin sections for the Details pane (ArgusApi.registerChatDetails).
  pluginSections(card: SessionCard): ChatPluginSection[];
  pluginAction(sessionId: string, key: string, itemId: string, value?: string): Promise<void>;
  onDidChangePluginSections(listener: () => void): { dispose(): void };
  // The Overview beside a project conversation; undefined for any other chat.
  projectOverview(sessionId: string): ProjectOverview | undefined;
  onDidChangeProjectOverview: vscode.Event<unknown>;
  setThreadArchived(sessionId: string, archived: boolean): Promise<void>;
  projectAction(action: ProjectAction): Promise<void>;
  composeProjects(record: SessionRecord): ComposeProject[];
  onDidChangeCompose: vscode.Event<unknown>;
  // Plugin scripts for the chat webview (ArgusApi.registerChatExtension).
  chatExtensions: ChatExtensionHub;
  // The usage status bar's reading, shared so chats don't each call the rate-limited endpoint. Null when it's off.
  planUsage(): PlanUsage | null | undefined;
  onDidChangePlanUsage: vscode.Event<unknown>;
  // Claude Code was just signed in from Argus.
  signedIn(): void;
  // A chat got the model picker's list from Claude Code (ArgusApi.models).
  setModels(models: ModelOption[]): void;
  // Argus search (Cmd+K): chats plus plugin search sources.
  search: Pick<SearchRegistry, "search" | "open">;
}

export interface ChatExtensionHub {
  list(): readonly ArgusChatExtension[];
  media(): string[];
  onDidChange(listener: () => void): { dispose(): void };
  onDidPost(listener: (id: string, message: unknown) => void): { dispose(): void };
  receive(id: string, message: unknown, reply: (message: unknown) => void): Promise<void>;
}

// Set while a window waits on an older chat background process. blocked: the window can't use it. waiting: it can,
// and the newer build takes over once every chat is idle.
export type Handover = "blocked" | "waiting";

// What the core sees of the chat bundle (out/chat/host.js).
export interface ChatHost extends vscode.Disposable {
  open(sessionId?: string, prompt?: string, column?: vscode.ViewColumn, options?: NewChatOptions, draft?: string): Promise<void>;
  // Starts a new chat in the project: its folders, model and instructions apply.
  openInProject(projectId: string): Promise<void>;
  openConversation(projectId: string, prompt?: string): Promise<void>;
  // Restarts an idle Argus chat so it picks up a project it just joined; a busy one picks it up on its next start.
  restartIfIdle(sessionId: string): boolean;
  // The chats the background process holds, whichever window shows them; empty when it can't be reached.
  daemonSessions(): Promise<string[]>;
  // Stops the turn a session is running; resolves when the session has none or isn't running.
  interruptSession(sessionId: string): Promise<void>;
  openGrid(sessionIds?: string[], groupId?: string): void;
  review(sessionId: string, target: { worktree?: string; prUrl?: string }): Promise<void>;
  isChatSession(sessionId: string): boolean;
  isViewing(sessionId: string): boolean;
  // Also true for a project thread whose conversation is on screen, which shows the thread's prompt as a card.
  isPromptOnScreen(sessionId: string): boolean;
  pendingFor(sessionId: string): PermissionRequest[];
  respond(sessionId: string, id: string, decision: PermissionDecision): void;
  send(sessionId: string, text: string): void;
  // Hands a PR's comments and merge state to the background process, which sends the chat what's new. False when another Claude process has the chat open.
  notifyPrActivity(chat: { sessionId: string; cwd: string; title?: string; open: boolean }, activity: PrActivity): Promise<boolean>;
  closeSession(sessionId: string): boolean;
  // Shows the search overlay in the active chat tab. False when no chat tab is active.
  showSearch(): boolean;
  // Signs Claude Code in with a Claude subscription. True once signed in.
  signIn(): Promise<boolean>;
  onDidChangePending: vscode.Event<void>;
  handover(): Handover | undefined;
  onDidChangeHandover: vscode.Event<void>;
  // Asks first, then ends the older process with its running chats so this build's process starts.
  restartChats(): Promise<void>;
  // The model picker's list from a short-lived Claude process (no chat needed, no tokens).
  loadModels(): Promise<ModelOption[]>;
}

export type ActivateChat = (context: vscode.ExtensionContext, deps: ChatDeps) => ChatHost;
