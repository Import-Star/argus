import type { CardInfo, SDKMessage } from "../../src/chat/protocol";

export type BackgroundState = "running" | "done" | "failed" | "stopped";

export interface BackgroundTask {
  id: string;
  kind: string;
  label: string;
  description: string;
  agentType?: string;
  toolUseId?: string;
  // The agent task that started this one, when it is a sub-agent's own command, monitor or agent.
  parentId?: string;
  state: BackgroundState;
  startedAt: number;
  endedAt?: number;
  // A background agent's worktree and branch, when it was started with isolation "worktree".
  worktreePath?: string;
  branch?: string;
  model?: string;
}

type BackgroundAgent = NonNullable<CardInfo["agents"]>[number];

interface Tracked extends BackgroundTask {
  runId?: string;
  background: boolean;
  ambient: boolean;
}

type System = Extract<SDKMessage, { type: "system" }>;

const LABELS: Record<string, string> = {
  local_bash: "shell",
  local_agent: "agent",
  monitor: "monitor",
  local_workflow: "workflow",
  mcp_task: "mcp task",
  remote_agent: "remote agent"
};

const STATES: Record<string, BackgroundState> = { running: "running", completed: "done", failed: "failed", killed: "stopped", stopped: "stopped" };

// Live messages carry no time, so each one is stamped as it reaches the webview; replayed history has its own timestamp.
const arrivals = new Map<string, number>();

export function noteArrival(message: SDKMessage): void {
  if (message.type === "system" && message.uuid) {
    const stamped = (message as { timestamp?: string }).timestamp;
    arrivals.set(message.uuid, (stamped && Date.parse(stamped)) || Date.now());
  }
}

function arrivedAt(message: System): number {
  return arrivals.get(message.uuid) ?? Date.now();
}

// A newer run of the same task replaces the old one; frames from an older run are late and ignored.
function touch(tasks: Map<string, Tracked>, id: string, runId: string | undefined, at: number): Tracked | undefined {
  const existing = tasks.get(id);
  if (existing && runId && existing.runId && runId < existing.runId) {
    return undefined;
  }
  if (existing && !(runId && existing.runId && runId > existing.runId)) {
    existing.runId ??= runId;
    return existing;
  }
  const created: Tracked = { id, runId, kind: "", label: "", description: "", state: "running", startedAt: at, background: true, ambient: false };
  tasks.set(id, created);
  return created;
}

function setKind(task: Tracked, kind: string | undefined): void {
  task.kind = kind ?? task.kind;
  task.label = LABELS[task.kind] ?? task.kind.replace(/^local_/, "").replace(/_/g, " ");
}

function finish(task: Tracked, state: BackgroundState, at: number): void {
  task.state = state;
  task.endedAt ??= at;
}

function apply(message: System, tasks: Map<string, Tracked>): void {
  const at = arrivedAt(message);
  switch (message.subtype) {
    case "task_started": {
      const task = touch(tasks, message.task_id, message.run_id, at);
      if (task) {
        setKind(task, message.task_type ?? (message.subagent_type ? "local_agent" : task.kind));
        Object.assign(task, {
          description: message.description,
          agentType: message.subagent_type ?? task.agentType,
          toolUseId: message.tool_use_id ?? task.toolUseId,
          parentId: message.parent_task_id ?? task.parentId,
          background: message.is_backgrounded ?? task.kind !== "local_agent",
          ambient: Boolean(message.ambient || message.skip_transcript)
        });
      }
      return;
    }
    case "task_updated": {
      const task = touch(tasks, message.task_id, message.run_id, at);
      if (task) {
        const state = STATES[message.patch.status ?? ""];
        task.description = message.patch.description ?? task.description;
        task.background = message.patch.is_backgrounded ?? task.background;
        if (state && state !== "running") {
          finish(task, state, at);
        }
      }
      return;
    }
    case "task_notification": {
      const task = touch(tasks, message.task_id, message.run_id, at);
      if (task) {
        task.toolUseId ??= message.tool_use_id;
        finish(task, message.status === "completed" ? "done" : message.status, at);
      }
      return;
    }
    case "background_tasks_changed": {
      const live = new Set(message.tasks.map((entry) => entry.task_id));
      for (const entry of message.tasks) {
        const task = touch(tasks, entry.task_id, entry.run_id, at);
        if (task) {
          // This list is what is running now; a notification before it may only have said an agent was waiting.
          if (task.state !== "running") {
            task.state = "running";
            task.endedAt = undefined;
          }
          setKind(task, task.kind || entry.task_type);
          Object.assign(task, {
            description: task.description || entry.description,
            agentType: task.agentType ?? entry.subagent_type,
            parentId: task.parentId ?? entry.parent_task_id,
            background: true,
            ambient: Boolean(entry.ambient)
          });
        }
      }
      for (const task of tasks.values()) {
        if (task.background && task.state === "running" && !live.has(task.id)) {
          finish(task, "done", at);
        }
      }
    }
  }
}

export function backgroundTasks(messages: SDKMessage[]): BackgroundTask[] {
  const tasks = new Map<string, Tracked>();
  for (const message of messages) {
    if (message.type === "system") {
      apply(message, tasks);
    }
  }
  // Claude Code also sends a "completed" notification when a sub-agent stops to wait on commands of its own. It is
  // still at work while any of them run.
  for (const task of tasks.values()) {
    if (task.kind === "local_agent" && task.state !== "running" && [...tasks.values()].some((child) => child.parentId === task.id && child.state === "running")) {
      task.state = "running";
      task.endedAt = undefined;
    }
  }
  return [...tasks.values()]
    .filter((task) => task.background && !task.ambient && !(task.kind === "local_agent" && tasks.get(task.parentId ?? "")?.kind === "local_workflow"))
    .map(({ runId, background, ambient, ...task }) => task);
}

// Adds what Claude Code's meta files say about background agents (see readBackgroundAgents): whether each is still
// running, which the message stream can't tell once the chat is reloaded from its transcript, and its worktree and
// branch. An agent the stream doesn't know, as after a reload, gets a row of its own.
export function withAgents(tasks: BackgroundTask[], agents: readonly BackgroundAgent[] | undefined): BackgroundTask[] {
  if (!agents?.length) {
    return tasks;
  }
  const merged = tasks.map((task) => ({ ...task }));
  for (const agent of agents) {
    const extra = { worktreePath: agent.worktreePath, branch: agent.branch, model: agent.model, startedAt: agent.startedAt };
    const task = merged.find((entry) => entry.kind === "local_agent" && (entry.id === agent.id || (agent.toolUseId !== undefined && entry.toolUseId === agent.toolUseId)));
    if (!task) {
      merged.push({
        id: agent.id,
        kind: "local_agent",
        label: "agent",
        description: agent.description,
        agentType: agent.agentType,
        toolUseId: agent.toolUseId,
        state: agent.state,
        endedAt: agent.endedAt,
        ...extra
      });
      continue;
    }
    Object.assign(task, extra, { description: task.description || agent.description, agentType: task.agentType ?? agent.agentType });
    if (agent.state === "running") {
      task.state = "running";
      task.endedAt = undefined;
    } else if (agent.state === "done" && task.state === "running") {
      task.state = "done";
      task.endedAt = agent.endedAt;
    }
  }
  return merged;
}
