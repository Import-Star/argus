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

// Adds a worktree for a thread at `<folder>/.claude/worktrees/<slug>` (where cards already recognise one) on a new `argus/<slug>` branch from HEAD, with a number added when either is taken.
export async function createThreadWorktree(folder: string, title: string): Promise<{ path: string; branch: string } | { error: string }> {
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
    await git(folder, ["worktree", "add", "-b", branch, dir]);
  } catch (error) {
    const { stderr } = error as { stderr?: string };
    return { error: `Could not create a worktree in ${folder}: ${(stderr || (error as Error).message).trim()}` };
  }
  return { path: dir, branch };
}
