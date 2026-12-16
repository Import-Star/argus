// The Explorer's side in main: listing a directory (with the exclude globs and git's ignored flag), watching the
// directories the page has open, and the file operations of its context menu. Everything is checked to be inside one
// of the window's folders first; the page only ever names paths.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import { sortEntries, validateName } from "../shared/explorer.ts";
import type { DirEntry } from "../shared/explorer.ts";

export function isInside(file: string, folders: readonly string[]): boolean {
  const caseless = process.platform === "win32" || process.platform === "darwin";
  const norm = (value: string) => {
    const resolved = path.resolve(value);
    return caseless ? resolved.toLowerCase() : resolved;
  };
  const target = norm(file);
  return folders.some((folder) => {
    const root = norm(folder);
    return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
  });
}

// The compiled exclude globs: true for a path relative to a folder ("/" separators) that is hidden.
export function excludeMatcher(globs: readonly string[]): (relative: string) => boolean {
  if (globs.length === 0) {
    return () => false;
  }
  const matchers = globs.map((glob) => picomatch(glob.replace(/\\/g, "/"), { dot: true, nocase: process.platform === "win32" || process.platform === "darwin" }));
  return (relative) => matchers.some((match) => match(relative));
}

// Which of `items` (entries of `dir`) git ignores. Empty when `dir` is not in a repository or git is missing.
// git runs in `root` (the workspace folder), not in `dir`: on Windows a process's working directory can't be deleted or
// renamed, and listing a folder that is changing must not block removing it. If the root is not itself in a repository
// (one is nested in it), git runs in `dir` as a fallback.
export async function gitIgnored(dir: string, items: ReadonlyArray<{ name: string; dir: boolean }>, root: string = dir): Promise<Set<string>> {
  if (root !== dir) {
    const rel = path.relative(root, dir).split(path.sep).join("/");
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      const found = await checkIgnore(root, items.map((item) => ({ ...item, name: `${rel}/${item.name}` })));
      if (found) {
        return new Set([...found].map((name) => name.slice(rel.length + 1)));
      }
    }
  }
  return (await checkIgnore(dir, items)) ?? new Set();
}

// null: git could not answer (not a repository there, or missing).
function checkIgnore(cwd: string, items: ReadonlyArray<{ name: string; dir: boolean }>): Promise<Set<string> | null> {
  return new Promise((resolve) => {
    if (items.length === 0) {
      resolve(new Set());
      return;
    }
    let settled = false;
    const done = (value: Set<string> | null) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    try {
      const child = spawn("git", ["check-ignore", "--stdin", "-z"], { cwd, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, timeout: 5000 });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => (out += chunk));
      child.on("error", () => done(null));
      child.on("close", (code) => {
        // 0: some are ignored; 1: none; anything else (128: not a repository): no answer.
        if (code !== 0 && code !== 1) {
          done(null);
          return;
        }
        const names = code === 0 ? out.split("\0").filter(Boolean).map((name) => name.replace(/\/$/, "")) : [];
        done(new Set(names));
      });
      child.stdin.on("error", () => {});
      // A trailing slash lets a rule like "build/" match a folder.
      child.stdin.end(items.map((item) => `${item.name}${item.dir ? "/" : ""}\0`).join(""));
    } catch {
      done(null);
    }
  });
}

function sameFile(a: string, b: string): boolean {
  try {
    const left = fs.statSync(a);
    const right = fs.statSync(b);
    return left.ino !== 0 && left.ino === right.ino && left.dev === right.dev;
  } catch {
    return false;
  }
}

export interface ListOptions {
  // The folder the listing is under (excludes are relative to it).
  root: string;
  exclude: readonly string[];
}

// One directory: its entries without the excluded ones, sorted, with git-ignored ones flagged.
export async function listDirectory(dir: string, options: ListOptions): Promise<DirEntry[]> {
  const matches = excludeMatcher(options.exclude);
  const found = await fs.promises.readdir(dir, { withFileTypes: true });
  const kept: DirEntry[] = [];
  for (const entry of found) {
    const relative = path.relative(options.root, path.join(dir, entry.name)).split(path.sep).join("/");
    if (matches(relative)) {
      continue;
    }
    let isDir = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      isDir = await fs.promises.stat(path.join(dir, entry.name)).then((stat) => stat.isDirectory(), () => false);
    }
    kept.push({ name: entry.name, dir: isDir });
  }
  const ignored = await gitIgnored(dir, kept, options.root);
  return sortEntries(kept.map((entry) => (ignored.has(entry.name) ? { ...entry, ignored: true } : entry)));
}

export interface ExplorerHost {
  folders(): readonly string[];
  exclude(): readonly string[];
  // Tells the page.
  send(name: string, params: unknown): void;
  // Asks before moving to the trash; true: go ahead.
  confirmTrash(file: string, isDir: boolean): Promise<boolean>;
  trash(file: string): Promise<void>;
  reveal(file: string): void;
  copy(text: string): void;
  openFile(file: string): void;
  // A file or folder was renamed: its open editors move with it.
  renamed(from: string, to: string): void;
  // Open editor tabs hold watchers on their folders, which block renaming or deleting a parent folder on Windows:
  // pause lets go of those on and under a path, resume watches again.
  pauseEditorWatchers(file: string): Promise<void>;
  resumeEditorWatchers(): void;
  openTerminal(dir: string): void;
}

const WATCH_DELAY_MS = 150;
// Windows and macOS can watch a whole tree with one handle. A watcher on each open folder would hold every folder
// open on Windows, and nothing (git, a shell, an agent) could then rename or move a parent of them.
const RECURSIVE_WATCH = process.platform === "win32" || process.platform === "darwin";

// A handle that was just closed (an editor's watcher) can still block a rename on Windows for a moment.
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || process.platform !== "win32" || (code !== "EPERM" && code !== "EBUSY")) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

export class ExplorerService {
  private readonly watchers = new Map<string, fs.FSWatcher>();
  // Recursive mode: one watcher per workspace folder, and the directories the page has open (as written by the page).
  private readonly rootWatchers = new Map<string, fs.FSWatcher>();
  private wanted = new Map<string, string>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly host: ExplorerHost;

  constructor(host: ExplorerHost) {
    this.host = host;
  }

  private rootFor(file: string): string | undefined {
    return this.host.folders().find((folder) => isInside(file, [folder]));
  }

  async list(seq: number, dir: string): Promise<void> {
    const root = this.rootFor(dir);
    if (!root) {
      this.host.send("explorer.listed", { seq, dir, error: "This folder is not part of the window." });
      return;
    }
    try {
      this.host.send("explorer.listed", { seq, dir, entries: await listDirectory(dir, { root, exclude: this.host.exclude() }) });
    } catch (error) {
      this.host.send("explorer.listed", { seq, dir, error: error instanceof Error ? error.message : String(error) });
    }
  }

  // The page says which directories it has open: watch those and nothing else.
  watch(dirs: readonly string[]): void {
    const wanted = new Set(dirs.filter((dir) => this.rootFor(dir)));
    if (RECURSIVE_WATCH) {
      this.watchRoots(wanted);
      return;
    }
    for (const [dir, watcher] of this.watchers) {
      if (!wanted.has(dir)) {
        watcher.close();
        this.watchers.delete(dir);
      }
    }
    for (const dir of wanted) {
      if (this.watchers.has(dir)) {
        continue;
      }
      try {
        const watcher = fs.watch(dir, { persistent: false }, () => this.changed(dir));
        watcher.on("error", () => {
          watcher.close();
          this.watchers.delete(dir);
        });
        this.watchers.set(dir, watcher);
      } catch {
        // A directory that is gone or can't be watched is just not live.
      }
    }
  }

  private watchRoots(wanted: ReadonlySet<string>): void {
    const key = (value: string) => path.resolve(value).toLowerCase();
    this.wanted = new Map([...wanted].map((dir) => [key(dir), dir]));
    const roots = new Set(this.host.folders().filter((root) => [...wanted].some((dir) => isInside(dir, [root]))));
    for (const [root, watcher] of this.rootWatchers) {
      if (!roots.has(root)) {
        watcher.close();
        this.rootWatchers.delete(root);
      }
    }
    for (const root of roots) {
      if (this.rootWatchers.has(root)) {
        continue;
      }
      try {
        const watcher = fs.watch(root, { persistent: false, recursive: true }, (_event, name) => {
          // The directory whose listing changed: the parent of what the event names (or every open one under the root).
          if (!name) {
            this.wanted.forEach((dir) => isInside(dir, [root]) && this.changed(dir));
            return;
          }
          const dir = this.wanted.get(key(path.dirname(path.join(root, name.toString()))));
          if (dir) {
            this.changed(dir);
          }
        });
        watcher.on("error", () => {
          watcher.close();
          this.rootWatchers.delete(root);
        });
        this.rootWatchers.set(root, watcher);
      } catch {
        // A folder that is gone or can't be watched is just not live.
      }
    }
  }

  private changed(dir: string): void {
    clearTimeout(this.timers.get(dir));
    this.timers.set(dir, setTimeout(() => {
      this.timers.delete(dir);
      this.host.send("explorer.changed", { dir });
    }, WATCH_DELAY_MS));
  }

  private fail(message: string): void {
    this.host.send("explorer.error", { message });
  }

  async create(parent: string, name: string, kind: "file" | "folder"): Promise<void> {
    const problem = validateName(name, process.platform === "win32");
    if (problem || !this.rootFor(parent)) {
      this.fail(problem ?? "That folder is not part of the window.");
      return;
    }
    const target = path.join(parent, name);
    if (fs.existsSync(target)) {
      this.fail(`A file or folder named "${name}" already exists here.`);
      return;
    }
    try {
      if (kind === "folder") {
        await fs.promises.mkdir(target);
      } else {
        await fs.promises.writeFile(target, "", { flag: "wx" });
      }
    } catch (error) {
      this.fail(`Could not create "${name}": ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.host.send("explorer.changed", { dir: parent });
    if (kind === "file") {
      this.host.openFile(target);
    } else {
      this.host.send("explorer.reveal", { path: target });
    }
  }

  async rename(file: string, name: string): Promise<void> {
    const problem = validateName(name, process.platform === "win32");
    if (problem || !this.rootFor(file) || this.host.folders().some((folder) => path.resolve(folder) === path.resolve(file))) {
      this.fail(problem ?? "That can't be renamed here.");
      return;
    }
    const target = path.join(path.dirname(file), name);
    if (target === file) {
      return;
    }
    // Only the same file under another case may "exist" already (a case-insensitive disk). On a case-sensitive one a
    // file that differs only in case is another file, and renaming over it would destroy it.
    if (fs.existsSync(target) && !(target.toLowerCase() === file.toLowerCase() && sameFile(target, file))) {
      this.fail(`A file or folder named "${name}" already exists here.`);
      return;
    }
    try {
      await this.host.pauseEditorWatchers(file);
      await renameWithRetry(file, target);
    } catch (error) {
      this.host.resumeEditorWatchers();
      this.fail(`Could not rename: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.host.renamed(file, target);
    this.host.send("explorer.renamed", { from: file, to: target });
    this.host.send("explorer.changed", { dir: path.dirname(file) });
  }

  async remove(file: string): Promise<void> {
    if (!this.rootFor(file) || this.host.folders().some((folder) => path.resolve(folder) === path.resolve(file))) {
      this.fail("That can't be deleted here.");
      return;
    }
    const stat = await fs.promises.lstat(file).catch(() => undefined);
    if (!stat) {
      return;
    }
    if (!(await this.host.confirmTrash(file, stat.isDirectory()))) {
      return;
    }
    try {
      await this.host.pauseEditorWatchers(file);
      await this.host.trash(file);
    } catch (error) {
      this.host.resumeEditorWatchers();
      this.fail(`Could not move "${path.basename(file)}" to the trash: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.host.resumeEditorWatchers();
    this.host.send("explorer.changed", { dir: path.dirname(file) });
  }

  copyPath(file: string, relative: boolean): void {
    const root = this.rootFor(file);
    if (!root) {
      return;
    }
    this.host.copy(relative ? path.relative(root, file).split(path.sep).join("/") || "." : file);
  }

  reveal(file: string): void {
    if (this.rootFor(file)) {
      this.host.reveal(file);
    }
  }

  openTerminal(file: string, isDir: boolean): void {
    if (this.rootFor(file)) {
      this.host.openTerminal(isDir ? file : path.dirname(file));
    }
  }

  dispose(): void {
    for (const watcher of this.watchers.values()) {
      watcher.close();
    }
    this.watchers.clear();
    for (const watcher of this.rootWatchers.values()) {
      watcher.close();
    }
    this.rootWatchers.clear();
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}

