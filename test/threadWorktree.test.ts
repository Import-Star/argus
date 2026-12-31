import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { projectThreads, type ThreadHost } from "../chat/daemon/projects.ts";
import type { OpenOptions } from "../src/chat/daemonProtocol.ts";
import { createProject, listThreads, writeProject } from "../src/services/argusProjects.ts";
import { isLinkedWorktree } from "../src/services/paths.ts";
import { createThreadWorktree, removeThreadWorktree, worktreeSlug } from "../src/services/threadWorktree.ts";

function repo(): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "argus-wt-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { cwd: folder });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "init");
  return folder;
}

describe("thread worktrees", () => {
  it("makes a safe slug from any title", () => {
    assert.equal(worktreeSlug("Fix: the $(rm -rf /) bug!"), "fix-the-rm-rf-bug");
    assert.equal(worktreeSlug("   "), "thread");
    assert.equal(worktreeSlug("é ü"), "thread");
    assert.ok(worktreeSlug("a".repeat(39) + " bbb").length <= 40);
    assert.doesNotMatch(worktreeSlug("a".repeat(39) + " bbb"), /-$/);
  });

  it("adds a worktree on a new branch, numbering a repeated title", async () => {
    const folder = repo();
    const first = await createThreadWorktree(folder, "Fix the bug");
    const second = await createThreadWorktree(folder, "Fix the bug");
    assert.deepEqual(first, { path: path.join(folder, ".claude", "worktrees", "fix-the-bug"), branch: "argus/fix-the-bug" });
    assert.ok("path" in second && second.path.endsWith("fix-the-bug-2") && second.branch === "argus/fix-the-bug-2");
    assert.ok("path" in first && isLinkedWorktree(first.path));
  });

  it("numbers worktrees for threads started at the same time", async () => {
    const folder = repo();
    const [first, second] = await Promise.all([createThreadWorktree(folder, "Fix it"), createThreadWorktree(folder, "fix-it!")]);
    assert.deepEqual(["path" in first && first.branch, "path" in second && second.branch].sort(), ["argus/fix-it", "argus/fix-it-2"]);
  });

  it("numbers worktrees for two folders that are the same repo, and works without .git/info", async () => {
    const folder = repo();
    fs.rmSync(path.join(folder, ".git", "info"), { recursive: true });
    const link = folder + "-link";
    fs.symlinkSync(folder, link);
    const [first, second] = await Promise.all([createThreadWorktree(folder, "Fix it"), createThreadWorktree(link, "Fix it")]);
    assert.deepEqual(["path" in first && first.branch, "path" in second && second.branch].sort(), ["argus/fix-it", "argus/fix-it-2"]);
  });

  it("keeps the worktrees out of git status, and removes one with its branch", async () => {
    const folder = repo();
    const made = await createThreadWorktree(folder, "Fix");
    assert.ok("path" in made);
    assert.equal(execFileSync("git", ["status", "--short"], { cwd: folder }).toString(), "");
    await removeThreadWorktree(folder, made);
    assert.ok(!fs.existsSync(made.path));
    assert.equal(execFileSync("git", ["branch", "--list", made.branch], { cwd: folder }).toString(), "");
  });

  it("refuses a folder inside a repo but not at its top level", async () => {
    const folder = repo();
    fs.mkdirSync(path.join(folder, "pkg"));
    const result = await createThreadWorktree(path.join(folder, "pkg"), "x");
    assert.ok("error" in result && /top level/.test(result.error));
  });

  it("reports git's error outside a repo", async () => {
    const result = await createThreadWorktree(fs.mkdtempSync(path.join(os.tmpdir(), "argus-wt-")), "x");
    assert.ok("error" in result && /Could not create a worktree/.test(result.error));
  });

  it("start_thread runs the thread in its worktree and message_thread resumes it there", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-wt-root-"));
    const folder = repo();
    const project = createProject({ name: "Acme", goal: "", folders: [folder] }, root);
    project.worktrees = true;
    writeProject(project, root);
    const opened: OpenOptions[] = [];
    const host: ThreadHost = { live: () => undefined, open: (options) => (opened.push(options), { meta: { status: "idle" }, send: () => {}, syncName: () => {} }) };
    const tools = projectThreads({ claudePath: "claude", env: {} } as unknown as OpenOptions, host, () => project, path.join(root, "sessions"), root);
    assert.match(await tools.start({ title: "Fix it", prompt: "go" }), /on branch argus\/fix-it/);
    assert.equal(opened[0].cwd, path.join(folder, ".claude", "worktrees", "fix-it"));
    await tools.message(listThreads(project.id, root)[0], "more");
    assert.equal(opened[1].cwd, opened[0].cwd);
    assert.equal(opened[1].resume, true);
  });

  it("start_thread removes the new worktree when the thread fails to open", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-wt-root-"));
    const folder = repo();
    const project = createProject({ name: "Acme", goal: "", folders: [folder] }, root);
    project.worktrees = true;
    writeProject(project, root);
    const host: ThreadHost = { live: () => undefined, open: () => { throw new Error("boom"); } };
    const tools = projectThreads({ claudePath: "claude", env: {} } as unknown as OpenOptions, host, () => project, path.join(root, "sessions"), root);
    await assert.rejects(tools.start({ title: "Fix it", prompt: "go" }), /boom/);
    assert.ok(!fs.existsSync(path.join(folder, ".claude", "worktrees", "fix-it")));
    assert.equal(execFileSync("git", ["branch", "--list", "argus/fix-it"], { cwd: folder }).toString(), "");
  });
});
