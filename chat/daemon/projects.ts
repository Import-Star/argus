import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { getSessionInfo, getSessionMessages, type SDKMessageOrigin } from "@anthropic-ai/claude-agent-sdk";
import type { OpenOptions } from "../../src/chat/daemonProtocol.ts";
import { threadReportText, type ChatMeta, type EffortLevel, type PermissionMode, type PermissionRequest, type ThreadPrompt } from "../../src/chat/protocol.ts";
import { addThread, listThreads, readProject, readThread, removeThread, threadSetup, writeInstructions, writeProject, type ArgusProject } from "../../src/services/argusProjects.ts";
import { textOf } from "../../src/chat/conversationText.ts";
import { readClaudeSettings } from "../../src/services/claudeSettings.ts";
import { writeChats } from "../../src/services/importChats.ts";
import { pathKey } from "../../src/services/paths.ts";
import type { SessionRecord } from "../../src/types.ts";
import { createThreadWorktree, removeThreadWorktree } from "../../src/services/threadWorktree.ts";

export interface StartThreadRequest {
  title: string;
  prompt: string;
  folder?: string;
  model?: string;
  effort?: EffortLevel;
}

// The part of AgentSession the tools use, so they can run against a stand-in.
export interface ThreadSession {
  meta: Pick<ChatMeta, "status" | "title">;
  lastMessage?: string;
  runningBackgroundTasks?: number;
  sessionCrons?: unknown[];
  send(prompt: string, images?: { mediaType: string; data: string }[], origin?: SDKMessageOrigin, report?: boolean): void;
  syncName(name: string): void;
}

export interface ThreadHost {
  live(sessionId: string): ThreadSession | undefined;
  // Opens the session in the daemon with no window attached, or returns the one already open.
  open(options: OpenOptions): ThreadSession;
}

// The tools only exist in the project conversation, so they run without asking.
export const PROJECT_TOOLS = new Set(["start_thread", "list_threads", "message_thread", "update_setup"].map((name) => `mcp__argus__${name}`));

const STATES: Record<string, string> = { working: "working", "needs-you": "waiting on you", idle: "idle", starting: "working", ended: "stopped", error: "stopped" };

// A thread's state for list_threads, in step with threadColumn in projectThreads.ts.
function threadState(session: ThreadSession | undefined, record: Partial<SessionRecord> | undefined): string {
  const state = session && (STATES[session.meta.status] ?? session.meta.status);
  if (state && state !== "idle") {
    return state;
  }
  if (record && (record.interruptedAt !== undefined || record.state === "working" || record.state === "permission" || record.state === "question")) {
    return session ? "interrupted" : "interrupted, not running";
  }
  if (!session) {
    return "not running";
  }
  return session.runningBackgroundTasks ? "working in the background" : session.sessionCrons?.length ? "scheduled to run again" : "idle";
}

function lastReply(messages: unknown[]): string | undefined {
  for (const message of [...messages].reverse()) {
    const { type, message: body } = message as { type?: string; message?: { content?: unknown } };
    const text = type === "assistant" ? textOf(body?.content) : "";
    if (text) {
      return text;
    }
  }
  return undefined;
}

// A session the daemon opens itself takes the opener's claude path, env and idle time and Claude Code's settings for its folder.
export function sessionOptions(base: OpenOptions, sessionId: string, cwd: string, resume: boolean, fields: Pick<OpenOptions, "title" | "model" | "effort"> & { permissionMode?: PermissionMode }): OpenOptions {
  const claude = readClaudeSettings(cwd);
  return {
    claudePath: base.claudePath,
    env: base.env,
    idleMinutes: base.idleMinutes,
    hiddenModels: base.hiddenModels,
    textOnly: base.textOnly,
    chrome: base.chrome,
    ...fields,
    sessionId,
    cwd,
    resume,
    additionalDirectories: [],
    permissionMode: fields.permissionMode ?? claude.permissionMode ?? "default",
    remoteControlAtStartup: claude.remoteControlAtStartup,
    color: undefined
  };
}

// A thread reports when it ends or fails a turn the project conversation started, with nothing left running; a stopped one reports at once.
// Idle only counts when a turn ends: background tasks reach 0 before the CLI starts the turn that reads their result.
export function shouldReport(state: { reportTurn: boolean; status: string; backgroundTasks: number; turnsOpen?: number; turnEnded?: boolean }): boolean {
  const done = state.status === "error" || (state.status === "idle" && state.turnEnded === true);
  return state.reportTurn && (state.status === "ended" || (done && state.backgroundTasks === 0 && !state.turnsOpen));
}

// What the report says: the thread's last message, or why it has none.
export function reportBody(state: { status: string; text?: string; error?: string }): string {
  if (state.status === "ended") {
    return `The thread was stopped before its turn ended.${state.text?.trim() ? ` Its last message: ${state.text.trim()}` : ""}`;
  }
  if (state.status === "error") {
    return `The thread stopped with an error: ${state.error ?? "unknown"}.${state.text?.trim() ? ` Its last message: ${state.text.trim()}` : ""}`;
  }
  return state.text?.trim() || "The thread's turn ended without a message.";
}

// The SDK holds a peer message from a prompting sender at a bypass recipient, so text from such a sender is never sent there.
export function withholdsText(senderMode: string, recipientMode: string): boolean {
  return recipientMode === "bypassPermissions" && senderMode !== "bypassPermissions";
}

// A withheld report becomes a fixed note: the conversation reads the thread with list_threads.
export function reportMessage(threadId: string, title: string, body: string, threadMode: string, recipientMode: string): { text: string; origin?: SDKMessageOrigin } {
  const bypass = threadMode === "bypassPermissions";
  if (withholdsText(threadMode, recipientMode)) {
    return { text: `Thread ${threadId} "${title}" has a report for you, but it runs with permission prompts and you don't, so Argus did not send it. Use list_threads to read its last message.`, origin: { kind: "task-notification" } };
  }
  return { text: threadReportText(title, body.trim()), origin: { kind: "peer", from: threadId, name: title, fromMode: bypass ? "bypass" : "prompting" } };
}

// Every prompt the threads of a project conversation's project wait on, oldest first; empty for any other chat.
export function threadPromptsFor(
  conversationId: string,
  sessions: Iterable<{ sessionId: string; title?: string; pending: PermissionRequest[] }>,
  membership: (sessionId: string) => { project: { id: string }; role: string } | undefined
): ThreadPrompt[] {
  const conversation = membership(conversationId);
  if (conversation?.role !== "conversation") {
    return [];
  }
  const prompts: ThreadPrompt[] = [];
  for (const session of sessions) {
    const thread = session.pending.length > 0 ? membership(session.sessionId) : undefined;
    if (thread?.role === "thread" && thread.project.id === conversation.project.id) {
      prompts.push(...session.pending.map((request) => ({ threadId: session.sessionId, title: session.title ?? "Untitled", request })));
    }
  }
  return prompts.sort((a, b) => a.request.createdAt - b.request.createdAt);
}

// What the project conversation's tools do. Threads get the conversation's own claude path, env and idle time.
export interface SetupChange {
  folders?: string[];
  instructions?: string;
}

// Applies what the user ticked in the setup card, to the project as it is on disk now.
export function applySetup(projectId: string, change: SetupChange, root?: string): string {
  const project = readProject(projectId, root);
  if (!project) {
    return "This project no longer exists.";
  }
  const done: string[] = [];
  const missing = (change.folders ?? []).filter((folder) => !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory());
  const added = (change.folders ?? []).filter((folder) => !missing.includes(folder) && !project.folders.some((known) => pathKey(known) === pathKey(folder)));
  if (added.length > 0) {
    writeProject({ ...project, folders: [...project.folders, ...added] }, root);
    done.push(`Added ${added.join(", ")} to the project's folders. New threads can run there; a thread already running keeps its folders.`);
  }
  if (missing.length > 0) {
    done.push(`Skipped ${missing.join(", ")}: no folder there.`);
  }
  if (change.instructions !== undefined) {
    writeInstructions(projectId, change.instructions, root);
    done.push("Replaced the project instructions. New threads start with them, and this conversation gets them on its next turn.");
  }
  return done.length > 0 ? done.join("\n") : "The user didn't pick any of the changes, so nothing changed.";
}

export function projectThreads(base: OpenOptions, host: ThreadHost, project: () => ArgusProject | undefined, sessionsDir: string, root?: string) {
  const current = (): ArgusProject => {
    const found = project();
    if (!found) {
      throw new Error("This project no longer exists.");
    }
    return found;
  };
  const PAUSED = "This project is paused, so no thread can be started or messaged. Tell the user; they resume it in the conversation's Settings tab.";

  const open = (sessionId: string, cwd: string, resume: boolean, fields: Pick<OpenOptions, "title" | "model" | "effort" | "permissionMode">): ThreadSession => host.open(sessionOptions(base, sessionId, cwd, resume, fields));

  const projectFolder = (folders: string[], requested: string | undefined): { folder: string } | { error: string } => {
    const folder = requested ? folders.find((allowed) => pathKey(allowed) === pathKey(requested)) : undefined;
    if (!folder) {
      return { error: folders.length > 0 ? `${requested ?? "No folder"} is not one of the project's folders: ${folders.join(", ")}.` : "The project has no folders, so a thread has nowhere to run. Ask the user to add one." };
    }
    return fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ? { folder } : { error: `No folder at ${folder}.` };
  };

  // Saved before claude starts, so the hook adds to this record and keeps the title over Claude's own.
  const saveTitle = (sessionId: string, cwd: string, title: string): void => {
    const now = Date.now();
    writeChats([{ sessionId, cwd: fs.realpathSync(cwd), startedAt: now, updatedAt: now, stateSince: now, state: "idle", title, titleSource: "thread", titled: true, prs: [] }], sessionsDir);
  };

  const readRecord = (sessionId: string): Partial<SessionRecord> | undefined => {
    try {
      return JSON.parse(fs.readFileSync(path.join(sessionsDir, `${sessionId}.json`), "utf8")) as Partial<SessionRecord>;
    } catch {
      // The thread hasn't started yet, or session tracking is off.
      return undefined;
    }
  };

  return {
    async start(request: StartThreadRequest): Promise<string> {
      const project = current();
      if (project.paused) {
        return PAUSED;
      }
      const { folders, id } = project;
      const found = projectFolder(folders, request.folder ?? folders[0]);
      if ("error" in found) {
        return found.error;
      }
      let { folder } = found;
      let worktree = "";
      let created: Awaited<ReturnType<typeof createThreadWorktree>> | undefined;
      if (project.worktrees) {
        created = await createThreadWorktree(folder, request.title);
        if ("error" in created) {
          return created.error;
        }
        folder = created.path;
        worktree = ` on branch ${created.branch}`;
      }
      const claude = readClaudeSettings(folder);
      const sessionId = randomUUID();
      const { model, effort, permissionMode } = threadSetup(project, { model: request.model, effort: request.effort }, claude);
      addThread(id, sessionId, { title: request.title, cwd: folder, model, effort }, root);
      const title = request.title.replace(/\s+/g, " ").trim().slice(0, 120);
      let session: ThreadSession;
      try {
        if (title) {
          saveTitle(sessionId, folder, title);
        }
        session = open(sessionId, folder, false, { title: request.title, model, effort, permissionMode });
      } catch (error) {
        removeThread(id, sessionId, root);
        fs.rmSync(path.join(sessionsDir, `${sessionId}.json`), { force: true });
        if (created && "path" in created) {
          await removeThreadWorktree(found.folder, created);
        }
        throw error;
      }
      session.syncName(request.title);
      session.send(request.prompt, [], undefined, true);
      return `Started thread ${sessionId} "${request.title}" in ${folder}${worktree}. It reports its last message back to you when its turn ends.`;
    },

    async list(): Promise<string> {
      const { id, folders } = current();
      const rows = await Promise.all(
        listThreads(id, root).map(async (sessionId) => {
          const thread = readThread(id, sessionId, root);
          const session = host.live(sessionId);
          const cwd = thread?.cwd ?? folders[0];
          const last = session?.lastMessage ?? (cwd ? lastReply(await getSessionMessages(sessionId, { dir: cwd }).catch(() => [])) : undefined);
          const title = session?.meta.title ?? thread?.title ?? (cwd ? (await getSessionInfo(sessionId, { dir: cwd }).catch(() => undefined))?.summary : undefined);
          return `- ${sessionId} "${title ?? "Untitled"}" (${threadState(session, readRecord(sessionId))}): ${last?.trim().slice(0, 500) ?? "no message yet"}`;
        })
      );
      return rows.length > 0 ? rows.join("\n") : "No threads yet.";
    },

    async message(threadId: string, text: string): Promise<string> {
      const project = current();
      if (project.paused) {
        return PAUSED;
      }
      const { id, folders } = project;
      const thread = listThreads(id, root).includes(threadId) ? readThread(id, threadId, root) : undefined;
      if (!thread) {
        return `${threadId} is not a thread of this project. Use list_threads for the ids.`;
      }
      const live = host.live(threadId);
      // A thread resumes where it started, even after that folder left the project: its transcript and work are there.
      const found = live ? undefined : projectFolder(thread.cwd ? [thread.cwd] : folders, thread.cwd ?? folders[0]);
      if (found && "error" in found) {
        return found.error;
      }
      const cwd = found?.folder;
      const claude = cwd ? readClaudeSettings(cwd) : undefined;
      const { model, effort, permissionMode } = threadSetup(project, thread, claude ?? {});
      const session = live ?? open(threadId, cwd as string, true, { title: thread.title, model, effort, permissionMode });
      const { status } = session.meta;
      session.send(text, [], undefined, true);
      if (status === "needs-you") {
        return `Queued for thread ${threadId}: it is waiting on an approval, so the message is delivered once the user answers it, in the thread or in its card in this chat.`;
      }
      return status === "working" ? `Queued for thread ${threadId}: it is working, so the message is delivered when its turn ends.` : `Sent to thread ${threadId}.`;
    }
  };
}
