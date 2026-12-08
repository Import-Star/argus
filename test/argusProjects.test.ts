import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { MAX_INSTRUCTIONS, projectPrompt } from "../src/chat/projectPrompt.ts";
import { addThread, createProject, isProjectNote, listProjects, notesDir, projectOfSession, readProject, threadSetup, writeProject } from "../src/services/argusProjects.ts";

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), "argus-projects-"));

describe("project store", () => {
  it("fills in missing keys and skips a broken project.json", () => {
    const dir = root();
    fs.mkdirSync(path.join(dir, "acme"));
    fs.writeFileSync(path.join(dir, "acme", "project.json"), JSON.stringify({ name: "Acme", folders: ["/work/acme", 7] }));
    fs.mkdirSync(path.join(dir, "broken"));
    fs.writeFileSync(path.join(dir, "broken", "project.json"), "{");
    assert.deepEqual(readProject("acme", dir), { id: "acme", name: "Acme", goal: "", folders: ["/work/acme"], conversationModel: undefined, threadModel: undefined, threadEffort: undefined, threadPermissionMode: undefined, conversationSessionId: undefined, conversationCwd: undefined, worktrees: false, paused: false, archived: false });
    assert.deepEqual(listProjects(dir).map((project) => project.id), ["acme"]);
  });

  it("round trips a project and numbers a repeated name", () => {
    const dir = root();
    const first = createProject({ name: "Acme Web!", goal: "Ship it", folders: ["/work/acme"] }, dir);
    const second = createProject({ name: "Acme Web!", goal: "", folders: [] }, dir);
    assert.deepEqual([first.id, second.id], ["acme-web", "acme-web-2"]);
    writeProject({ ...first, threadModel: "sonnet", paused: true }, dir);
    assert.deepEqual(JSON.parse(JSON.stringify(readProject("acme-web", dir))), { ...first, threadModel: "sonnet", paused: true });
    assert.ok(fs.statSync(notesDir("acme-web", dir)).isDirectory());
  });

  it("finds the project of a thread and of the project conversation", () => {
    const dir = root();
    const project = createProject({ name: "Acme", goal: "", folders: [] }, dir);
    addThread(project.id, "thread-1", {}, dir);
    writeProject({ ...project, conversationSessionId: "conversation-1" }, dir);
    assert.equal(projectOfSession("thread-1", dir)?.role, "thread");
    assert.equal(projectOfSession("conversation-1", dir)?.role, "conversation");
    assert.equal(projectOfSession("other", dir), undefined);
  });

  it("treats only files inside the notes folder as notes", () => {
    const dir = root();
    const notes = notesDir("acme", dir);
    assert.ok(isProjectNote("acme", path.join(notes, "MEMORY.md"), dir));
    assert.ok(!isProjectNote("acme", notes, dir));
    assert.ok(!isProjectNote("acme", path.join(notes, "..", "instructions.md"), dir));
    assert.ok(!isProjectNote("acme", path.join(dir, "acme-two", "memory", "a.md"), dir));
  });

  it("does not follow a symlink out of the notes folder", { skip: process.platform === "win32" }, () => {
    const dir = root();
    const notes = notesDir("acme", dir);
    fs.mkdirSync(notes, { recursive: true });
    fs.symlinkSync(os.tmpdir(), path.join(notes, "link"));
    assert.ok(!isProjectNote("acme", path.join(notes, "link", "a.md"), dir));
    assert.ok(isProjectNote("acme", path.join(notes, "new", "a.md"), dir));
    fs.symlinkSync(path.join(os.tmpdir(), "argus-missing-target.md"), path.join(notes, "dangling.md"));
    fs.symlinkSync(path.join(os.tmpdir(), "argus-missing-dir"), path.join(notes, "dlink"));
    assert.ok(!isProjectNote("acme", path.join(notes, "dangling.md"), dir));
    assert.ok(!isProjectNote("acme", path.join(notes, "dlink", "a.md"), dir));
  });
});

describe("projectPrompt", () => {
  const project = { id: "acme", name: "Acme", goal: "Ship the site", folders: [], worktrees: false, paused: false, archived: false };

  it("names the role and includes goal, instructions and the notes index", () => {
    const thread = projectPrompt(project, "thread", "Use pnpm.", "- [Deploy](deploy.md)", "/notes");
    assert.match(thread, /thread of the project/);
    assert.match(thread, /end every turn with a short report/);
    assert.match(thread, /Ship the site/);
    assert.match(thread, /Use pnpm\./);
    assert.match(thread, /\/notes/);
    assert.match(thread, /\[Deploy\]\(deploy\.md\)/);
    const conversation = projectPrompt(project, "conversation", "", "", "/notes");
    assert.match(conversation, /You coordinate the project's work; threads do it/);
    assert.match(conversation, /Report from thread/);
  });

  it("cuts instructions at the cap and leaves empty sections out", () => {
    const long = projectPrompt(project, "thread", "§".repeat(MAX_INSTRUCTIONS + 500), "", "/notes");
    assert.equal(long.split("§").length - 1, MAX_INSTRUCTIONS);
    assert.match(long, /Cut off/);
    assert.doesNotMatch(projectPrompt({ ...project, goal: "" }, "thread", " ", "", "/notes"), /## Goal|## Project instructions|MEMORY\.md\n/);
  });
});

describe("threadSetup", () => {
  it("prefers the thread, then the project, then Claude Code's settings", () => {
    const project = { threadModel: "project-model", threadEffort: "low" };
    assert.deepEqual(threadSetup(project, { model: "thread-model" }, { model: "claude-model", effort: "high" }), { model: "thread-model", effort: "low", permissionMode: "default" });
    assert.deepEqual(threadSetup({}, undefined, { model: "claude-model", effort: "high" }), { model: "claude-model", effort: "high", permissionMode: "default" });
  });

  it("takes the permission mode from the project, then Claude Code, then default", () => {
    assert.equal(threadSetup({ threadPermissionMode: "auto" }, undefined, { permissionMode: "plan" }).permissionMode, "auto");
    assert.equal(threadSetup({}, undefined, { permissionMode: "plan" }).permissionMode, "plan");
  });
});
