import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const HOOK = path.join(import.meta.dirname, "..", "hooks", "session-tracker.ts");
let home: string;

function fire(event: Record<string, unknown>): void {
  const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ session_id: "s1", cwd: home, ...event }), env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

function saved(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(home, ".claude", "argus", "sessions", "s1.json"), "utf8"));
}

beforeEach(() => {
  // The real path: Windows runners' temp folder is a short 8.3 name and macOS's is behind a symlink, while the hook
  // reports paths as git and the file system resolve them.
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "argus-home-")));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("session-tracker hook", () => {
  it("records the prompt time on UserPromptSubmit", () => {
    const before = Date.now();
    fire({ hook_event_name: "UserPromptSubmit", prompt: "fix the bug" });
    const record = saved();
    assert.equal(record.state, "working");
    assert.equal(record.lastPrompt, "fix the bug");
    assert.ok((record.lastPromptAt as number) >= before);
  });
  it("keeps an unread reply as done when the session ends", () => {
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    fire({ hook_event_name: "Stop", last_assistant_message: "done" });
    fire({ hook_event_name: "SessionEnd", reason: "other" });
    assert.equal(saved().state, "done");
  });
  it("remembers a turn that was cut short when the session starts again, until it runs another turn", () => {
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    const promptAt = saved().lastPromptAt;
    fire({ hook_event_name: "SessionEnd", reason: "other" });
    for (const source of ["resume", "resume"]) {
      fire({ hook_event_name: "SessionStart", source });
      assert.deepEqual([saved().state, saved().interruptedAt], ["idle", promptAt]);
    }
    fire({ hook_event_name: "UserPromptSubmit", prompt: "carry on" });
    assert.equal(saved().interruptedAt, undefined);
    fire({ hook_event_name: "SessionStart", source: "compact" });
    assert.equal(saved().interruptedAt, undefined);
    fire({ hook_event_name: "Stop" });
    fire({ hook_event_name: "SessionStart", source: "resume" });
    assert.equal(saved().interruptedAt, undefined);
  });
  it("leaves lastPromptAt alone on Stop", () => {
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    const promptAt = saved().lastPromptAt;
    fire({ hook_event_name: "Stop", last_assistant_message: "done" });
    const record = saved();
    assert.equal(record.state, "done");
    assert.equal(record.lastPromptAt, promptAt);
  });
  it("takes the last title Claude Code wrote, as a fork writes only custom-title", () => {
    const transcript = path.join(home, "t.jsonl");
    const write = (...entries: object[]) => fs.writeFileSync(transcript, entries.map((entry) => JSON.stringify(entry)).join("\n"));
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    write({ type: "ai-title", aiTitle: "Parent" }, { type: "custom-title", sessionId: "s1", customTitle: "Parent (fork)" });
    fire({ hook_event_name: "Stop", transcript_path: transcript });
    assert.equal(saved().title, "Parent (fork)");
    write({ type: "custom-title", customTitle: "Parent (fork)" }, { type: "ai-title", aiTitle: "Newer" });
    fire({ hook_event_name: "Stop", transcript_path: transcript });
    assert.equal(saved().title, "Newer");
  });
  it("keeps a title renamed on the card", () => {
    const transcript = path.join(home, "t.jsonl");
    fs.writeFileSync(transcript, JSON.stringify({ type: "ai-title", aiTitle: "Claude's" }));
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    const file = path.join(home, ".claude", "argus", "sessions", "s1.json");
    fs.writeFileSync(file, JSON.stringify({ ...saved(), title: "Mine", titleSource: "user" }));
    fire({ hook_event_name: "Stop", transcript_path: transcript });
    assert.equal(saved().title, "Mine");
  });
  it("notes when the turn wrote a file or opened a PR, and not when it only read", () => {
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    fire({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "a.ts" } });
    assert.equal(saved().producedAt, undefined);
    fire({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: "a.ts" } });
    const edited = saved().producedAt as number;
    assert.ok(edited >= (saved().lastPromptAt as number));
    fire({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "gh pr list" }, tool_response: { stdout: "https://github.com/acme/app/pull/1\n" } });
    assert.equal(saved().producedAt, edited);
    fire({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "gh pr create --fill" }, tool_response: { stdout: "https://github.com/acme/app/pull/2\n" } });
    assert.ok((saved().producedAt as number) >= edited);
  });
  it("links a PR opened with gh pr create from the PowerShell tool", () => {
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    fire({ hook_event_name: "PostToolUse", tool_name: "PowerShell", tool_input: { command: "gh pr create --fill" }, tool_response: { stdout: "https://github.com/acme/app/pull/3\r\n", stderr: "" } });
    assert.deepEqual(saved().prs, ["https://github.com/acme/app/pull/3"]);
  });
  it("keeps a question a question when its permission request follows", () => {
    const question = { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Blue or green?" }] } };
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    fire({ hook_event_name: "PreToolUse", ...question });
    fire({ hook_event_name: "PermissionRequest", ...question });
    fire({ hook_event_name: "Notification", notification_type: "permission_prompt" });
    assert.equal(saved().state, "question");
    assert.equal(saved().pending, "Blue or green?");
  });
  it("lists the PRs a sub-agent or workflow agent opens for the parent session", () => {
    fire({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    const pr = (n: number, agent_type: string) => ({
      hook_event_name: "PostToolUse",
      agent_id: `a${n}`,
      agent_type,
      tool_name: "Bash",
      tool_input: { command: "gh pr create --fill" },
      tool_response: { stdout: `https://github.com/acme/app/pull/${n}\n` }
    });
    fire(pr(1, "general-purpose"));
    fire(pr(2, "workflow-subagent"));
    const prs = fs.readFileSync(path.join(home, ".claude", "argus", "sessions", "s1.prs"), "utf8");
    assert.equal(prs, "https://github.com/acme/app/pull/1\nhttps://github.com/acme/app/pull/2\n");
    assert.deepEqual(saved().prs, []);
  });
  it("links a worktree created by git worktree add", () => {
    const { repo, git } = makeRepo();
    const wt = path.join(home, "wt");
    git("worktree", "add", "-q", wt);
    fire({ hook_event_name: "PostToolUse", cwd: repo, tool_name: "Bash", tool_input: { command: `git worktree add ${wt}` } });
    assert.deepEqual(saved().worktrees, [fs.realpathSync(wt)]);
  });
  it("reads the path after flags that take no value", () => {
    const { repo, git } = makeRepo();
    const wt = path.join(home, "wt");
    git("worktree", "add", "-q", "-b", "fix/x", wt, "HEAD");
    const command = `cd ${repo} && git worktree add -q -b fix/x ${wt} HEAD && ln -s a b`;
    fire({ hook_event_name: "PostToolUse", cwd: home, tool_name: "Bash", tool_input: { command } });
    assert.deepEqual(saved().worktrees, [fs.realpathSync(wt)]);
  });
  it("resolves a relative path from a cd earlier in the same command", () => {
    const { git } = makeRepo();
    const wt = path.join(home, "wt");
    git("worktree", "add", "-q", wt);
    fs.mkdirSync(path.join(home, "a", "b"), { recursive: true });
    fire({ hook_event_name: "PostToolUse", cwd: path.join(home, "a", "b"), tool_name: "Bash", tool_input: { command: "cd ~/repo && git worktree add -q -b fix/x ../wt origin/main" } });
    assert.deepEqual(saved().worktrees, [fs.realpathSync(wt)]);
  });
  it("expands a variable set earlier in the same command", () => {
    const { repo, git } = makeRepo();
    const wt = path.join(home, "wt");
    git("worktree", "add", "-q", wt);
    const command = `WT=${wt} && cd ${repo} && git worktree add -q -b fix/x "$WT" origin/main && cd "\${WT}"`;
    fire({ hook_event_name: "PostToolUse", cwd: home, tool_name: "Bash", tool_input: { command } });
    assert.deepEqual(saved().worktrees, [fs.realpathSync(wt)]);
  });
  it("stops a variable and a cd at the semicolon that ends them", () => {
    const { repo, git } = makeRepo();
    const wt = path.join(home, "wt");
    git("worktree", "add", "-q", wt);
    const command = `cd ${repo}; WT=${home}; git worktree add -q -b fix/x $WT/wt origin/main`;
    fire({ hook_event_name: "PostToolUse", cwd: home, tool_name: "Bash", tool_input: { command } });
    assert.deepEqual(saved().worktrees, [fs.realpathSync(wt)]);
  });
  it("links a worktree that only exists by a later hook, as when the command ran in the background", () => {
    const { repo, git } = makeRepo();
    const wt = path.join(home, "wt");
    fire({ hook_event_name: "PostToolUse", cwd: repo, tool_name: "Bash", tool_input: { command: `git worktree add ${wt}` } });
    assert.equal(saved().worktrees, undefined);
    git("worktree", "add", "-q", wt);
    fire({ hook_event_name: "Stop", last_assistant_message: "done" });
    const record = saved();
    assert.deepEqual(record.worktrees, [fs.realpathSync(wt)]);
    assert.equal(record.pendingWorktrees, undefined);
  });
  // VS Code passes the folder as `c:\...` while git prints `C:/...`; Windows ignores the difference.
  const respelt = (folder: string) => (process.platform === "win32" ? folder.toLowerCase() : folder);
  it("does not take a main checkout for a worktree from a subfolder spelt in another case", () => {
    const { repo } = makeRepo();
    fs.mkdirSync(path.join(repo, "sub"));
    fire({ hook_event_name: "PostToolUse", cwd: respelt(path.join(repo, "sub")), tool_name: "Bash", tool_input: { command: "ls" } });
    assert.equal(saved().worktrees, undefined);
  });
  it("does not record a worktree again under another spelling", () => {
    const { git } = makeRepo();
    const wt = path.join(home, "wt");
    git("worktree", "add", "-q", wt);
    fs.mkdirSync(path.join(wt, "sub"));
    fire({ hook_event_name: "PostToolUse", cwd: wt, tool_name: "Bash", tool_input: { command: "ls" } });
    const file = path.join(home, ".claude", "argus", "sessions", "s1.json");
    fs.writeFileSync(file, JSON.stringify({ ...saved(), worktrees: [respelt(wt)] }));
    fire({ hook_event_name: "PostToolUse", cwd: respelt(path.join(wt, "sub")), tool_name: "Bash", tool_input: { command: "ls" } });
    assert.deepEqual(saved().worktrees, [respelt(wt)]);
  });
  it("shows a file under the session's folder relative to it, whatever its spelling", () => {
    fire({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: respelt(path.join(home, "src", "a.ts")) } });
    assert.equal(saved().lastTool, `Read(${path.join("src", "a.ts")})`);
  });
  it("stops retrying a pending worktree after ten minutes", () => {
    fire({ hook_event_name: "PostToolUse", cwd: home, tool_name: "Bash", tool_input: { command: `git worktree add ${path.join(home, "never")}` } });
    const file = path.join(home, ".claude", "argus", "sessions", "s1.json");
    const record = saved();
    fs.writeFileSync(file, JSON.stringify({ ...record, pendingWorktrees: [{ path: path.join(home, "never"), since: Date.now() - 11 * 60_000 }] }));
    fire({ hook_event_name: "Stop", last_assistant_message: "done" });
    assert.equal(saved().pendingWorktrees, undefined);
  });
  it("records the folder and project of a docker compose up", () => {
    const command = `export COMPOSE_PROJECT_NAME=wt1 && cd ${path.join(home, "repo")} && docker compose --file=infra/compose.yml up -d db`;
    fire({ hook_event_name: "PostToolUse", cwd: home, tool_name: "Bash", tool_input: { command } });
    fire({ hook_event_name: "PostToolUse", cwd: home, tool_name: "Bash", tool_input: { command: "docker-compose -p other up" } });
    assert.deepEqual(saved().composeStacks, [{ dir: path.join(home, "repo", "infra"), project: "wt1" }, { dir: home, project: "other" }]);
  });
  it("ignores docker compose commands that create no containers", () => {
    fire({ hook_event_name: "PostToolUse", cwd: home, tool_name: "Bash", tool_input: { command: "docker compose -f a.yml logs -f up" } });
    assert.equal(saved().composeStacks, undefined);
  });
});

function makeRepo(): { repo: string; git: (...args: string[]) => void } {
  const repo = path.join(home, "repo");
  fs.mkdirSync(repo);
  const git = (...args: string[]) => {
    spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  };
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  return { repo, git };
}
