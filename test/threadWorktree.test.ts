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
import { createThreadWorktree, worktreeSlug } from "../src/services/threadWorktree.ts";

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
    const tools = projectThreads({ claudePath: "claude", env: {} } as unknown as OpenOptions, host, () => project, root);
    assert.match(await tools.start({ title: "Fix it", prompt: "go" }), /on branch argus\/fix-it/);
    assert.equal(opened[0].cwd, path.join(folder, ".claude", "worktrees", "fix-it"));
    await tools.message(listThreads(project.id, root)[0], "more");
    assert.equal(opened[1].cwd, opened[0].cwd);
    assert.equal(opened[1].resume, true);
  });
});
