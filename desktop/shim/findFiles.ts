// workspace.findFiles: the files under each workspace folder that match a glob. In a git repository the list comes
// from `git ls-files --cached --others --exclude-standard -z` (so .gitignore is honoured and node_modules is not
// walked); anywhere else, or when git is missing or fails, from a directory walk that skips node_modules and .git.
// Globs are matched with picomatch against the path relative to the folder (or to a RelativePattern's base), with
// "/" separators, dotfiles included, as VS Code does.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import picomatch from "picomatch";

export interface PatternLike {
  base: string;
  pattern: string;
}

export type GlobInput = string | PatternLike;

export interface FindOptions {
  // Roots to search when the include pattern is a plain string (the workspace folders).
  folders: string[];
  include: GlobInput;
  // undefined and null: nothing is excluded (VS Code would apply files.exclude; Argus Desktop has no such setting).
  exclude?: GlobInput | null;
  maxResults?: number;
  isCancelled?: () => boolean;
  // The git executable (tests point it at a name that does not exist).
  git?: string;
  // Called with how each root was listed, for the log and tests.
  onSource?: (root: string, source: "git" | "walk") => void;
}

const WALK_SKIPS = new Set(["node_modules", ".git"]);
const matchers = new Map<string, (path: string) => boolean>();

function matcherFor(pattern: string): (path: string) => boolean {
  let matcher = matchers.get(pattern);
  if (!matcher) {
    // Windows separators in a pattern are not escapes here: globs are written with "/".
    matcher = picomatch(pattern.replace(/\\/g, "/"), { dot: true, nocase: process.platform === "win32" || process.platform === "darwin" });
    if (matchers.size > 200) {
      matchers.clear();
    }
    matchers.set(pattern, matcher);
  }
  return matcher;
}

const toPosix = (value: string) => value.split(path.sep).join("/");

// The pattern as a test on a path relative to `root`; a RelativePattern from another base applies when `root` is inside it.
function relativeTest(glob: GlobInput | null | undefined, root: string): ((relative: string) => boolean) | undefined {
  if (glob === null || glob === undefined) {
    return undefined;
  }
  if (typeof glob === "string") {
    const test = matcherFor(glob);
    return (relative) => test(relative);
  }
  const base = path.resolve(glob.base);
  const test = matcherFor(glob.pattern);
  const absolute = path.resolve(root);
  if (base === absolute) {
    return (relative) => test(relative);
  }
  // A base elsewhere: test the path relative to that base.
  return (relative) => test(toPosix(path.relative(base, path.join(absolute, relative))));
}

function gitList(root: string, git: string): Promise<{ files: string[]; folders: string[] } | undefined> {
  return new Promise((resolve) => {
    execFile(git, ["-C", root, "ls-files", "-s", "--cached", "--others", "--exclude-standard", "-z"], { maxBuffer: 256 * 1024 * 1024, windowsHide: true, timeout: 60000 }, (error, stdout) => {
      if (error) {
        resolve(undefined);
        return;
      }
      // -s prefixes tracked entries with "<mode> <sha> <stage>\t"; untracked ones are bare paths. Gitlinks (mode 160000,
      // submodules) and untracked nested repositories ("dir/") are folders, listed separately: VS Code's search looks inside them.
      const files: string[] = [];
      const folders: string[] = [];
      for (const raw of String(stdout).split("\0")) {
        const match = /^(\d{6}) [0-9a-f]+ \d\t([\s\S]*)$/.exec(raw);
        const entry = match ? match[2] : raw;
        if (!entry) {
          continue;
        }
        if (match?.[1] === "160000" || entry.endsWith("/")) {
          folders.push(entry.replace(/\/+$/, ""));
        } else {
          files.push(entry);
        }
      }
      resolve({ files, folders });
    });
  });
}

// Files of a git listing plus the files inside its nested repositories / submodules (recursively).
async function expandFolders(listing: { files: string[]; folders: string[] }, root: string, git: string, limit: number, isCancelled: () => boolean, depth = 0): Promise<string[]> {
  const listed = [...listing.files];
  for (const folder of listing.folders) {
    if (depth > 8 || isCancelled()) {
      break;
    }
    const inner = path.join(root, folder);
    const nested = await gitList(inner, git);
    const inside = nested ? await expandFolders(nested, inner, git, limit, isCancelled, depth + 1) : await walk(inner, () => true, undefined, limit, isCancelled);
    for (const entry of inside) {
      listed.push(`${folder}/${entry}`);
    }
  }
  return listed;
}

async function walk(root: string, accept: (relative: string) => boolean, pruned: ((relative: string) => boolean) | undefined, limit: number, isCancelled: () => boolean): Promise<string[]> {
  const found: string[] = [];
  const visit = async (relativeDir: string): Promise<void> => {
    if (found.length >= limit || isCancelled()) {
      return;
    }
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(path.join(root, relativeDir), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (found.length >= limit || isCancelled()) {
        return;
      }
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!WALK_SKIPS.has(entry.name) && !pruned?.(`${relative}/__argus_probe__`)) {
          await visit(relative);
        }
      } else if (entry.isFile() && accept(relative)) {
        found.push(relative);
      }
    }
  };
  await visit("");
  return found;
}

// Absolute paths of the matches, at most maxResults.
export async function findFilePaths(options: FindOptions): Promise<string[]> {
  const limit = options.maxResults === undefined || options.maxResults <= 0 ? Number.POSITIVE_INFINITY : options.maxResults;
  const isCancelled = options.isCancelled ?? (() => false);
  const roots = typeof options.include === "string" ? options.folders : [options.include.base];
  const results: string[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    if (results.length >= limit || isCancelled()) {
      break;
    }
    const include = relativeTest(options.include, root);
    const exclude = relativeTest(options.exclude, root);
    if (!include) {
      continue;
    }
    const accept = (relative: string) => include(relative) && !exclude?.(relative);
    let candidates: string[] | undefined;
    const tracked = await gitList(root, options.git ?? "git");
    if (tracked) {
      options.onSource?.(root, "git");
      candidates = [];
      const wanted = new Set<string>();
      const listed = await expandFolders(tracked, root, options.git ?? "git", limit - results.length, isCancelled);
      for (const entry of listed) {
        // git prints "/" separators on every platform.
        if (!wanted.has(entry) && accept(entry)) {
          wanted.add(entry);
          candidates.push(entry);
        }
      }
      // Tracked files that were deleted are still listed; drop them (only as many as the limit needs are checked).
      const existing: string[] = [];
      for (const entry of candidates) {
        if (existing.length + results.length >= limit || isCancelled()) {
          break;
        }
        try {
          await fs.access(path.join(root, entry));
          existing.push(entry);
        } catch {
          // gone
        }
      }
      candidates = existing;
    } else {
      options.onSource?.(root, "walk");
      candidates = await walk(root, accept, exclude, limit - results.length, isCancelled);
    }
    for (const relative of candidates) {
      const absolute = path.join(root, ...relative.split("/"));
      if (results.length >= limit) {
        break;
      }
      if (!seen.has(absolute)) {
        seen.add(absolute);
        results.push(absolute);
      }
    }
  }
  return results;
}
