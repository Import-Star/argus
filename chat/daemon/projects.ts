import { randomUUID } from "crypto";
import * as fs from "fs";
import { getSessionInfo, getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import type { OpenOptions } from "../../src/chat/daemonProtocol.ts";
import type { ChatMeta, EffortLevel } from "../../src/chat/protocol.ts";
import { addThread, listThreads, readThread, removeThread, type ArgusProject } from "../../src/services/argusProjects.ts";
import { readClaudeSettings } from "../../src/services/claudeSettings.ts";
import { pathKey } from "../../src/services/paths.ts";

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
  send(prompt: string): void;
  syncName(name: string): void;
}

export interface ThreadHost {
  live(sessionId: string): ThreadSession | undefined;
  // Opens the session in the daemon with no window attached, or returns the one already open.
  open(options: OpenOptions): ThreadSession;
}

// The tools only exist in the project conversation, which has nobody to click Allow when a report wakes it.
export const PROJECT_TOOLS = new Set(["start_thread", "list_threads", "message_thread"].map((name) => `mcp__argus__${name}`));

const STATES: Record<string, string> = { working: "working", "needs-you": "waiting on you", idle: "idle", starting: "working", ended: "stopped", error: "stopped" };

export function textOfContent(content: unknown): string {
  return Array.isArray(content) ? content.flatMap((part: { type?: string; text?: string }) => (part.type === "text" && part.text ? [part.text] : [])).join("\n") : "";
}

function textOf(messages: unknown[]): string | undefined {
  for (const message of [...messages].reverse()) {
    const { type, message: body } = message as { type?: string; message?: { content?: unknown } };
    const text = type === "assistant" ? textOfContent(body?.content) : "";
    if (text) {
      return text;
    }
  }
  return undefined;
}

// What the project conversation's tools do. Threads get the conversation's own claude path, env and idle time.
export function projectThreads(base: OpenOptions, host: ThreadHost, project: () => ArgusProject | undefined, root?: string) {
  const current = (): ArgusProject => {
    const found = project();
    if (!found) {
      throw new Error("This project no longer exists.");
    }
    return found;
  };

  const open = (sessionId: string, cwd: string, resume: boolean, fields: Pick<OpenOptions, "title" | "model" | "effort">): ThreadSession => {
    const claude = readClaudeSettings(cwd);
    return host.open({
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
      permissionMode: claude.permissionMode ?? "default",
      remoteControlAtStartup: claude.remoteControlAtStartup,
      color: undefined
    });
  };

  return {
    async start(request: StartThreadRequest): Promise<string> {
      const { folders, threadModel, threadEffort, id } = current();
      const requested = request.folder ?? folders[0];
      const folder = requested ? folders.find((allowed) => pathKey(allowed) === pathKey(requested)) : undefined;
      if (!folder) {
        return folders.length > 0 ? `${requested ?? "No folder"} is not one of the project's folders: ${folders.join(", ")}.` : "The project has no folders, so a thread has nowhere to run. Ask the user to add one.";
      }
      if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
        return `No folder at ${folder}.`;
      }
      const claude = readClaudeSettings(folder);
      const sessionId = randomUUID();
      const model = request.model ?? threadModel ?? claude.model;
      const effort = request.effort ?? (threadEffort as EffortLevel | undefined) ?? claude.effort;
      addThread(id, sessionId, { title: request.title, cwd: folder, model, effort, startedByConversation: true }, root);
      try {
        const session = open(sessionId, folder, false, { title: request.title, model, effort });
        session.syncName(request.title);
        session.send(request.prompt);
      } catch (error) {
        removeThread(id, sessionId, root);
        throw error;
      }
      return `Started thread ${sessionId} "${request.title}" in ${folder}. Use list_threads to check on it.`;
    },

    async list(): Promise<string> {
      const { id, folders } = current();
      const rows = await Promise.all(
        listThreads(id, root).map(async (sessionId) => {
          const thread = readThread(id, sessionId, root);
          const session = host.live(sessionId);
          const cwd = thread?.cwd ?? folders[0];
          const last = session?.lastMessage ?? (cwd ? textOf(await getSessionMessages(sessionId, { dir: cwd }).catch(() => [])) : undefined);
          const title = session?.meta.title ?? thread?.title ?? (cwd ? (await getSessionInfo(sessionId, { dir: cwd }).catch(() => undefined))?.summary : undefined);
          return `- ${sessionId} "${title ?? "Untitled"}" (${session ? (STATES[session.meta.status] ?? session.meta.status) : "not running"}): ${last?.trim().slice(0, 500) ?? "no message yet"}`;
        })
      );
      return rows.length > 0 ? rows.join("\n") : "No threads yet.";
    },

    async message(threadId: string, text: string): Promise<string> {
      const { id, folders, threadModel, threadEffort } = current();
      const thread = listThreads(id, root).includes(threadId) ? readThread(id, threadId, root) : undefined;
      if (!thread) {
        return `${threadId} is not a thread of this project. Use list_threads for the ids.`;
      }
      const cwd = thread.cwd ?? folders[0];
      const claude = cwd ? readClaudeSettings(cwd) : undefined;
      const model = thread.model ?? threadModel ?? claude?.model;
      const effort = (thread.effort as EffortLevel | undefined) ?? (threadEffort as EffortLevel | undefined) ?? claude?.effort;
      const session = host.live(threadId) ?? (cwd ? open(threadId, cwd, true, { title: thread.title, model, effort }) : undefined);
      if (!session) {
        return "The thread has no folder to resume in.";
      }
      addThread(id, threadId, { ...thread, startedByConversation: true }, root);
      session.send(text);
      return `Sent to thread ${threadId}.`;
    }
  };
}
