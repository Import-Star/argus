import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { applySetup, projectThreads, reportBody, reportMessage, shouldReport, threadPromptsFor, type ThreadHost, type ThreadSession } from "../chat/daemon/projects.ts";
import type { OpenOptions } from "../src/chat/daemonProtocol.ts";
import { addThread, createProject, listThreads, readInstructions, readProject, readThread } from "../src/services/argusProjects.ts";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-tools-"));
  const folder = path.join(root, "acme");
  fs.mkdirSync(folder);
  const project = createProject({ name: "Acme", goal: "", folders: [folder] }, root);
  const opened: OpenOptions[] = [];
  const sent: string[] = [];
  const named: string[] = [];
  const live = new Map<string, ThreadSession>();
  const host: ThreadHost = {
    live: (id) => live.get(id),
    open: (options) => {
      opened.push(options);
      return { meta: { status: "idle" }, send: (text) => sent.push(text), syncName: (name) => named.push(name) };
    }
  };
  const base = { claudePath: "claude", env: {}, hiddenModels: [], idleMinutes: 60, textOnly: true, chrome: true, model: "opus", effort: "max" } as unknown as OpenOptions;
  return { root, folder, project, opened, sent, named, live, tools: projectThreads(base, host, () => project, path.join(root, "sessions"), root) };
}

describe("project conversation tools", () => {
  it("starts a thread in a project folder and refuses another folder", async () => {
    const { root, folder, project, opened, sent, named, tools } = setup();
    assert.match(await tools.start({ title: "Elsewhere", prompt: "x", folder: os.tmpdir() }), /not one of the project's folders/);
    assert.equal(opened.length, 0);
    await tools.start({ title: "Fix it", prompt: "Fix the bug", model: "haiku" });
    const [id] = listThreads(project.id, root);
    assert.equal(opened[0].sessionId, id);
    assert.equal(opened[0].cwd, folder);
    assert.equal(opened[0].model, "haiku");
    assert.equal(opened[0].resume, false);
    assert.deepEqual(sent, ["Fix the bug"]);
    assert.deepEqual(named, ["Fix it"]);
    assert.equal(opened[0].textOnly, true);
    assert.equal(opened[0].chrome, true);
    assert.deepEqual(readThread(project.id, id, root), { title: "Fix it", cwd: folder, model: "haiku", effort: opened[0].effort });
  });

  it("keeps a thread's title when Claude Code writes its own after it", async () => {
    const { root, folder, project } = setup();
    const sessions = path.join(root, ".claude", "argus", "sessions");
    const tools = projectThreads({ env: {} } as unknown as OpenOptions, { live: () => undefined, open: () => ({ meta: { status: "idle" }, send: () => {}, syncName: () => {} }) }, () => project, sessions, root);
    const titleAfterTurn = async (title: string) => {
      const before = listThreads(project.id, root);
      await tools.start({ title, prompt: "go" });
      const id = listThreads(project.id, root).find((thread) => !before.includes(thread)) as string;
      const transcript = path.join(root, `${id}.jsonl`);
      fs.writeFileSync(transcript, [{ type: "custom-title", customTitle: title }, { type: "ai-title", aiTitle: "Claude's" }].map((entry) => JSON.stringify(entry)).join("\n"));
      for (const event of [{ hook_event_name: "UserPromptSubmit", prompt: "go" }, { hook_event_name: "Stop", transcript_path: transcript }]) {
        spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "hooks", "session-tracker.ts")], { input: JSON.stringify({ session_id: id, cwd: folder, ...event }), env: { ...process.env, HOME: root, USERPROFILE: root } });
      }
      return JSON.parse(fs.readFileSync(path.join(sessions, `${id}.json`), "utf8")).title;
    };
    assert.equal(await titleAfterTurn("Fix it"), "Fix it");
    assert.equal(await titleAfterTurn(" "), "Claude's");
  });

  it("resumes a thread the daemon has closed and rejects an unknown id", async () => {
    const { root, project, opened, sent, tools } = setup();
    await tools.start({ title: "Fix it", prompt: "go", model: "haiku" });
    const [id] = listThreads(project.id, root);
    const effort = opened[0].effort;
    opened.length = 0;
    await tools.message(id, "also add a test");
    assert.equal(opened[0].resume, true);
    assert.equal(opened[0].model, "haiku");
    assert.equal(opened[0].effort, effort);
    assert.deepEqual(sent.at(-1), "also add a test");
    assert.match(await tools.message("nope", "hi"), /not a thread of this project/);
  });

  it("resumes a thread started outside the tools with the project's model and effort", async () => {
    const { root, folder, project, opened, tools } = setup();
    project.threadModel = "haiku";
    project.threadEffort = "low";
    addThread(project.id, "s1", { cwd: folder }, root);
    await tools.message("s1", "hi");
    assert.equal(opened[0].model, "haiku");
    assert.equal(opened[0].effort, "low");
  });

  it("runs a thread in the project's own spelling of the folder and lists its live title", async () => {
    const { folder, opened, tools, live } = setup();
    await tools.start({ title: "Fix it", prompt: "go", folder: `${folder}${path.sep}` });
    assert.equal(opened[0].cwd, folder);
    const [, id] = (await tools.list()).match(/^- (\S+) "Fix it"/) ?? [];
    live.set(id, { meta: { status: "idle", title: "Renamed" }, lastMessage: "Done", send: () => {}, syncName: () => {} });
    assert.match(await tools.list(), /"Renamed" \(idle\): Done/);
  });

  it("tells a thread that waits on background work, will run again or was cut short from an idle one", async () => {
    const { root, folder, project, tools, live } = setup();
    addThread(project.id, "t1", { title: "Export", cwd: folder }, root);
    fs.mkdirSync(path.join(root, "sessions"), { recursive: true });
    const state = async (record: object, session?: Partial<ThreadSession>) => {
      fs.writeFileSync(path.join(root, "sessions", "t1.json"), JSON.stringify(record));
      live.delete("t1");
      if (session) {
        live.set("t1", { meta: { status: "idle" }, lastMessage: "Started", send: () => {}, syncName: () => {}, ...session });
      }
      return (await tools.list()).match(/"Export" \(([^)]+)\)/)?.[1];
    };
    assert.equal(await state({ state: "done" }, { runningBackgroundTasks: 1 }), "working in the background");
    assert.equal(await state({ state: "done" }, { runningBackgroundTasks: 0, sessionCrons: [{}] }), "scheduled to run again");
    assert.equal(await state({ state: "done" }, {}), "idle");
    assert.equal(await state({ state: "working" }, {}), "interrupted");
    assert.equal(await state({ state: "working" }, { meta: { status: "working" } }), "working");
    assert.equal(await state({ state: "idle", interruptedAt: 1 }, {}), "interrupted");
    assert.equal(await state({ state: "permission" }), "interrupted, not running");
    assert.equal(await state({ state: "done" }), "not running");
  });

  it("refuses an id that points outside the threads folder", async () => {
    const { root, project, opened, tools } = setup();
    const before = fs.readFileSync(path.join(root, project.id, "project.json"), "utf8");
    assert.match(await tools.message("../project", "hi"), /not a thread of this project/);
    assert.equal(opened.length, 0);
    assert.equal(fs.readFileSync(path.join(root, project.id, "project.json"), "utf8"), before);
  });

  it("leaves no thread behind when the session fails to open", async () => {
    const { root, project } = setup();
    const failing = projectThreads({} as OpenOptions, { live: () => undefined, open: () => { throw new Error("claude not found"); } }, () => project, path.join(root, "sessions"), root);
    await assert.rejects(failing.start({ title: "Fix it", prompt: "go" }), /claude not found/);
    assert.deepEqual(listThreads(project.id, root), []);
    assert.deepEqual(fs.readdirSync(path.join(root, "sessions")), []);
  });

  it("says when a message only queued, and resumes a thread in its saved folder after the project dropped it", async () => {
    const { root, folder, project, opened, live, tools } = setup();
    addThread(project.id, "s1", { cwd: folder }, root);
    live.set("s1", { meta: { status: "needs-you" }, send: () => {}, syncName: () => {} });
    assert.match(await tools.message("s1", "hi"), /^Queued.*waiting on an approval/);
    live.set("s1", { meta: { status: "working" }, send: () => {}, syncName: () => {} });
    assert.match(await tools.message("s1", "hi"), /^Queued.*working/);
    live.clear();
    addThread(project.id, "s2", { cwd: os.tmpdir() }, root);
    addThread(project.id, "s3", { cwd: path.join(os.tmpdir(), "argus-no-such-folder") }, root);
    assert.match(await tools.message("s3", "hi"), /^No folder at/);
    assert.equal(opened.length, 0);
    assert.match(await tools.message("s2", "hi"), /^Sent to thread s2/);
    assert.deepEqual(opened.map((options) => options.cwd), [os.tmpdir()]);
  });
});

describe("thread reports", () => {
  const idle = { reportTurn: true, status: "idle", backgroundTasks: 0, turnEnded: true };

  it("reports only a finished turn the conversation started", () => {
    assert.equal(shouldReport(idle), true);
    assert.equal(shouldReport({ ...idle, reportTurn: false }), false);
    assert.equal(shouldReport({ ...idle, backgroundTasks: 1 }), false);
    assert.equal(shouldReport({ ...idle, status: "needs-you" }), false);
    assert.equal(shouldReport({ ...idle, status: "error" }), true);
  });

  it("says why a failed or silent turn has no message", () => {
    assert.equal(reportBody({ status: "idle", text: " Done. " }), "Done.");
    assert.match(reportBody({ status: "error", error: "spawn failed" }), /stopped with an error: spawn failed/);
    assert.match(reportBody({ status: "error", text: "Looking.", error: "exit 1" }), /error: exit 1\. Its last message: Looking\./);
    assert.match(reportBody({ status: "idle" }), /ended without a message/);
  });

  it("holds off while an earlier turn's result is still coming, and reports a stopped thread at once", () => {
    assert.equal(shouldReport({ ...idle, turnsOpen: 1 }), false);
    assert.equal(shouldReport({ ...idle, status: "ended", backgroundTasks: 1 }), true);
  });

  it("waits for the turn that reads a finished background task's result, not the moment the task ends", () => {
    assert.equal(shouldReport({ ...idle, turnEnded: false }), false);
    assert.equal(shouldReport({ ...idle, status: "error", turnEnded: false }), true);
    assert.match(reportBody({ status: "ended", text: "Half done." }), /stopped before.*Half done\./);
  });

  it("declares the thread's own permission class and never sends a prompting thread's text to a bypass conversation", () => {
    const origin = (thread: string, conversation: string) => reportMessage("t1", "Fix it", "Done.\n", thread, conversation).origin as { fromMode: string } | undefined;
    assert.equal(origin("bypassPermissions", "default")?.fromMode, "bypass");
    assert.equal(origin("default", "default")?.fromMode, "prompting");
    assert.equal((origin("default", "bypassPermissions") as unknown as { kind: string }).kind, "task-notification");
    assert.doesNotMatch(reportMessage("t1", "Fix it", "Done.", "default", "bypassPermissions").text, /Done\./);
    assert.equal(reportMessage("t1", "Fix it", "Done.\n", "default", "default").text, 'Report from thread "Fix it":\n\nDone.');
  });
});

describe("thread prompts", () => {
  const request = (id: string, createdAt: number) => ({ id, toolName: "Bash", input: { command: "npm test" }, createdAt });
  const roles: Record<string, { project: { id: string }; role: string }> = {
    conv: { project: { id: "acme" }, role: "conversation" },
    a: { project: { id: "acme" }, role: "thread" },
    b: { project: { id: "acme" }, role: "thread" },
    other: { project: { id: "globex" }, role: "thread" }
  };
  const sessions = [
    { sessionId: "conv", title: "Acme conversation", pending: [request("c1", 1)] },
    { sessionId: "b", title: "Docs", pending: [request("b1", 3)] },
    { sessionId: "a", pending: [request("a1", 2)] },
    { sessionId: "other", title: "Other", pending: [request("o1", 0)] },
    { sessionId: "loose", title: "Loose", pending: [request("l1", 0)] }
  ];

  it("gives a conversation only its own project's thread prompts, oldest first", () => {
    const prompts = threadPromptsFor("conv", sessions, (id) => roles[id]);
    assert.deepEqual(
      prompts.map((prompt) => [prompt.threadId, prompt.title, prompt.request.id]),
      [
        ["a", "Untitled", "a1"],
        ["b", "Docs", "b1"]
      ]
    );
  });

  it("gives a chat that isn't a project conversation none", () => {
    assert.deepEqual(threadPromptsFor("a", sessions, (id) => roles[id]), []);
    assert.deepEqual(threadPromptsFor("loose", sessions, (id) => roles[id]), []);
  });
});

describe("update_setup", () => {
  it("adds only new folders that exist, replaces the instructions, and says when nothing was picked", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-setup-"));
    const have = fs.mkdtempSync(path.join(os.tmpdir(), "argus-have-"));
    const add = fs.mkdtempSync(path.join(os.tmpdir(), "argus-add-"));
    const project = createProject({ name: "Acme", goal: "", folders: [have] }, root);
    const result = applySetup(project.id, { folders: [have, add, path.join(add, "missing")], instructions: "Use branches." }, root);
    assert.deepEqual(readProject(project.id, root)?.folders, [have, add]);
    assert.equal(readInstructions(project.id, root), "Use branches.");
    assert.match(result, /Skipped .*missing: no folder there/);
    assert.match(applySetup(project.id, { folders: [] }, root), /nothing changed/);
    assert.match(applySetup("gone", { folders: [add] }, root), /no longer exists/);
    for (const dir of [root, have, add]) fs.rmSync(dir, { recursive: true });
  });
});
