import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { backgroundTasks, withAgents } from "../chat/webview/backgroundTasks.ts";
import type { SDKMessage } from "../src/chat/protocol.ts";
import { readBackgroundAgents, withAgentTimers } from "../src/services/backgroundAgents.ts";
import type { BackgroundAgent } from "../src/types.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";

function sessionFolder(): { transcript: string; subagents: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-agents-"));
  const subagents = path.join(root, SESSION, "subagents");
  fs.mkdirSync(subagents, { recursive: true });
  return { transcript: path.join(root, `${SESSION}.jsonl`), subagents };
}

function writeAgent(folder: string, id: string, meta: Record<string, unknown>, lastWrite?: Date): void {
  fs.writeFileSync(path.join(folder, `agent-${id}.meta.json`), JSON.stringify(meta));
  const transcript = path.join(folder, `agent-${id}.jsonl`);
  fs.writeFileSync(transcript, `${JSON.stringify({ type: "user", timestamp: new Date().toISOString() })}\n`);
  if (lastWrite) {
    fs.utimesSync(transcript, lastWrite, lastWrite);
  }
}

describe("readBackgroundAgents", () => {
  it("reads running, finished and stopped background agents and skips foreground ones", () => {
    const { transcript, subagents } = sessionFolder();
    const processStart = Date.now() - 60_000;
    writeAgent(subagents, "a1", {
      agentType: "general-purpose",
      description: "Build HD-207",
      model: "sonnet",
      toolUseId: "toolu_1",
      worktreePath: "/repo/.claude/worktrees/agent-a1",
      worktreeBranch: "worktree-agent-a1",
      requestShape: "background",
      finished: true
    });
    // No finished flag: it is still at work, or waiting on its own background commands.
    writeAgent(subagents, "a2", { agentType: "Explore", description: "Bring branches up to date", requestShape: "background" });
    // No finished flag and nothing written since the process started: it died with an earlier process.
    writeAgent(subagents, "a3", { agentType: "general-purpose", description: "Old", requestShape: "background" }, new Date(processStart - 3_600_000));
    writeAgent(subagents, "a4", { agentType: "general-purpose", description: "Foreground", requestShape: "foreground", finished: true });

    const agents = readBackgroundAgents(transcript, SESSION, processStart);
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    assert.deepEqual([...byId.keys()].sort(), ["a1", "a2", "a3"]);
    assert.equal(byId.get("a1")?.state, "done");
    assert.equal(byId.get("a1")?.branch, "worktree-agent-a1");
    assert.equal(byId.get("a1")?.worktreePath, "/repo/.claude/worktrees/agent-a1");
    assert.equal(byId.get("a1")?.toolUseId, "toolu_1");
    assert.equal(byId.get("a2")?.state, "running");
    assert.equal(byId.get("a2")?.endedAt, undefined);
    assert.equal(byId.get("a3")?.state, "stopped");

    // A closed session runs nothing.
    assert.equal(readBackgroundAgents(transcript, SESSION, undefined).find((agent) => agent.id === "a2")?.state, "stopped");
  });

  it("sees an agent finish even when its folder's listing is cached", () => {
    const { transcript, subagents } = sessionFolder();
    writeAgent(subagents, "b1", { agentType: "general-purpose", description: "Long run", requestShape: "background" });
    assert.equal(readBackgroundAgents(transcript, SESSION, 0)[0].state, "running");
    const meta = path.join(subagents, "agent-b1.meta.json");
    fs.writeFileSync(meta, JSON.stringify({ agentType: "general-purpose", description: "Long run", requestShape: "background", finished: true }));
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(meta, later, later);
    assert.equal(readBackgroundAgents(transcript, SESSION, 0)[0].state, "done");
  });

  it("returns nothing when the session has no sub-agents folder", () => {
    assert.deepEqual(readBackgroundAgents(path.join(os.tmpdir(), "argus-none", `${SESSION}.jsonl`), SESSION, 0), []);
  });
});

describe("withAgentTimers", () => {
  const agent = (id: string, state: BackgroundAgent["state"]): BackgroundAgent => ({ id, description: `agent ${id}`, agentType: "general-purpose", state, startedAt: 100 });

  it("replaces the transcript's agent timers with the running background agents", () => {
    const timers = withAgentTimers(
      [
        { kind: "command", label: "npm test", since: 50 },
        { kind: "agent", label: "from the transcript", since: 60 }
      ],
      [agent("a1", "running"), agent("a2", "done")]
    );
    assert.deepEqual(timers, [
      { kind: "command", label: "npm test", since: 50 },
      { kind: "agent", label: "agent a1", since: 100 }
    ]);
  });

  it("keeps the transcript's timers when there are no meta files", () => {
    const timers = [{ kind: "agent" as const, label: "from the transcript", since: 60 }];
    assert.deepEqual(withAgentTimers(timers, undefined), timers);
  });
});

function system(subtype: string, fields: Record<string, unknown>): SDKMessage {
  return { type: "system", subtype, uuid: `${subtype}-${Math.random()}`, session_id: SESSION, ...fields } as unknown as SDKMessage;
}

describe("background tasks in the chat's details pane", () => {
  const started = system("task_started", { task_id: "a2", tool_use_id: "toolu_2", description: "Bring branches up to date", task_type: "local_agent", subagent_type: "general-purpose", is_backgrounded: true });
  const shell = { task_id: "b1", task_type: "local_bash", description: "npm run test:e2e", parent_task_id: "a2" };
  const waiting = system("task_notification", { task_id: "a2", status: "completed", summary: 'Agent "Bring branches up to date" is waiting on its own background work', output_file: "" });

  it("keeps an agent running while a command it started is still running", () => {
    const tasks = backgroundTasks([started, system("background_tasks_changed", { tasks: [shell] }), waiting]);
    assert.equal(tasks.find((task) => task.id === "a2")?.state, "running");
    assert.equal(tasks.find((task) => task.id === "b1")?.parentId, "a2");
  });

  it("finishes the agent once its commands are done and it reports", () => {
    const tasks = backgroundTasks([
      started,
      system("background_tasks_changed", { tasks: [shell] }),
      waiting,
      system("task_notification", { task_id: "b1", status: "completed", summary: "", output_file: "" }),
      system("background_tasks_changed", { tasks: [] }),
      system("task_notification", { task_id: "a2", status: "completed", summary: 'Agent "Bring branches up to date" finished', output_file: "" })
    ]);
    assert.equal(tasks.find((task) => task.id === "a2")?.state, "done");
  });

  const fromMeta: BackgroundAgent = {
    id: "a2",
    description: "Bring branches up to date",
    agentType: "general-purpose",
    toolUseId: "toolu_2",
    worktreePath: "/repo/.claude/worktrees/agent-a2",
    branch: "worktree-agent-a2",
    state: "running",
    startedAt: 1_000
  };

  it("adds background agents the messages don't mention, as after a reload", () => {
    const [task] = withAgents(backgroundTasks([]), [fromMeta]);
    assert.equal(task.id, "a2");
    assert.equal(task.kind, "local_agent");
    assert.equal(task.state, "running");
    assert.equal(task.branch, "worktree-agent-a2");
    assert.equal(task.startedAt, 1_000);
  });

  it("trusts the meta file over a notification that only said the agent was waiting", () => {
    const tasks = withAgents(backgroundTasks([started, waiting]), [fromMeta]);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].state, "running");
    assert.equal(tasks[0].worktreePath, "/repo/.claude/worktrees/agent-a2");
  });
});
