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

// Which of `names` (entries of `dir`) git ignores. Empty when `dir` is not in a repository or git is missing.
export function gitIgnored(dir: string, items: ReadonlyArray<{ name: string; dir: boolean }>): Promise<Set<string>> {
  return new Promise((resolve) => {
    if (items.length === 0) {
      resolve(new Set());
      return;
    }
    let settled = false;
    const done = (value: Set<string>) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    try {
      const child = spawn("git", ["check-ignore", "--stdin", "-z"], { cwd: dir, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, timeout: 5000 });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => (out += chunk));
      child.on("error", () => done(new Set()));
      child.on("close", (code) => {
        // 0: some are ignored; 1: none; 128: not a repository.
        const names = code === 0 ? out.split("\0").filter(Boolean).map((name) => name.replace(/\/$/, "")) : [];
        done(new Set(names));
      });
      child.stdin.on("error", () => {});
      // A trailing slash lets a rule like "build/" match a folder.
      child.stdin.end(items.map((item) => `${item.name}${item.dir ? "/" : ""}\0`).join(""));
    } catch {
      done(new Set());
    }
  });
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
  const ignored = await gitIgnored(dir, kept);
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
  openTerminal(dir: string): void;
}

const WATCH_DELAY_MS = 150;

export class ExplorerService {
  private readonly watchers = new Map<string, fs.FSWatcher>();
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
    // Only a change of case may "exist" already (the same file on a case-insensitive disk).
    if (fs.existsSync(target) && target.toLowerCase() !== file.toLowerCase()) {
      this.fail(`A file or folder named "${name}" already exists here.`);
      return;
    }
    try {
      await fs.promises.rename(file, target);
    } catch (error) {
      this.fail(`Could not rename: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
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
      await this.host.trash(file);
    } catch (error) {
      this.fail(`Could not move "${path.basename(file)}" to the trash: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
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
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}

