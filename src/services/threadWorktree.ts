import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";

const run = promisify(execFile);

export const worktreeSlug = (title: string): string => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "thread";

const git = (folder: string, args: string[]) => run("git", args, { cwd: folder, windowsHide: true });

async function branchExists(folder: string, branch: string): Promise<boolean> {
  return git(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
}

async function commonDir(folder: string): Promise<string> {
  return path.resolve(folder, (await git(folder, ["rev-parse", "--git-common-dir"])).stdout.trim());
}

// Keeps `.claude/worktrees/` out of `git status` and `git add -A` in the main checkout without touching a tracked file.
async function ignoreWorktrees(folder: string): Promise<void> {
  const exclude = path.join(await commonDir(folder), "info", "exclude");
  const entry = ".claude/worktrees/";
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  const current = fs.readFileSync(exclude, { encoding: "utf8", flag: "a+" });
  if (!current.split(/\r?\n/).includes(entry)) {
    fs.appendFileSync(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}${entry}\n`);
  }
}

// Removes a worktree and its branch after the thread it was made for failed to open.
export async function removeThreadWorktree(folder: string, worktree: { path: string; branch: string }): Promise<void> {
  await git(folder, ["worktree", "remove", "--force", worktree.path]).catch(() => undefined);
  await git(folder, ["branch", "-D", worktree.branch]).catch(() => undefined);
}

const queues = new Map<string, Promise<unknown>>();

// Adds a worktree for a thread at `<folder>/.claude/worktrees/<slug>` (where cards already recognise one) on a new `argus/<slug>` branch from HEAD, with a number added when either is taken.
export async function createThreadWorktree(folder: string, title: string): Promise<{ path: string; branch: string } | { error: string }> {
  const key = await commonDir(folder).then((dir) => fs.realpathSync(dir), () => path.resolve(folder));
  const next = (queues.get(key) ?? Promise.resolve()).then(() => addWorktree(folder, title));
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => queues.get(key) === tail && queues.delete(key));
  return next;
}

async function addWorktree(folder: string, title: string): Promise<{ path: string; branch: string } | { error: string }> {
  const slug = worktreeSlug(title);
  let name = slug;
  let branch = `argus/${name}`;
  let dir = path.join(folder, ".claude", "worktrees", name);
  for (let n = 2; fs.existsSync(dir) || (await branchExists(folder, branch)); n++) {
    name = `${slug}-${n}`;
    branch = `argus/${name}`;
    dir = path.join(folder, ".claude", "worktrees", name);
  }
  try {
    if ((await git(folder, ["rev-parse", "--show-prefix"])).stdout.trim()) {
      return { error: `${folder} is inside a git repo but is not its top level, so a thread worktree can't start there. Use the repo root as the project folder.` };
    }
    await ignoreWorktrees(folder);
    await git(folder, ["worktree", "add", "-b", branch, dir]);
  } catch (error) {
    const { stderr } = error as { stderr?: string };
    return { error: `Could not create a worktree in ${folder}: ${(stderr || (error as Error).message).trim()}` };
  }
  return { path: dir, branch };
}
