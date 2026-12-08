// The list of files Go to File searches: every file of the window's folders (git's list where the folder is a
// repository, so .gitignore is honoured; a directory walk elsewhere), built here in main and sent to the window page,
// which matches it as the user types. The list is cached: Ctrl+P shows the old list at once and a rebuild replaces it
// when it finishes. Reuses the shim's findFiles, so the extension's workspace.findFiles and this agree.
import { findFilePaths } from "../shim/findFiles.ts";
import path from "node:path";

// What a walk (and a git list) leaves out: version control folders, dependencies and caches.
// (picomatch does not take braces inside braces: one flat list, matching the name itself or anything under it.)
export const INDEX_EXCLUDE = "**/{.git,.hg,.svn,node_modules,__pycache__,.pytest_cache,.mypy_cache,.venv,.DS_Store}{,/**}";

// More than this many files in all the folders: the list stops there and the page says so.
export const INDEX_CAP = 50000;

export interface FileList {
  folders: string[];
  // Per folder: the files under it, "/" separators, relative to it.
  files: string[][];
  capped: boolean;
}

export interface IndexOptions {
  cap?: number;
  git?: string;
}

// Lists the files of each folder. The cap is shared: the folders are listed in order until it is used up.
export async function buildFileList(folders: readonly string[], options: IndexOptions = {}, isCancelled: () => boolean = () => false): Promise<FileList> {
  const cap = options.cap ?? INDEX_CAP;
  const files: string[][] = [];
  let total = 0;
  let capped = false;
  for (const folder of folders) {
    if (isCancelled()) {
      break;
    }
    const left = cap - total;
    if (left <= 0) {
      files.push([]);
      capped = true;
      continue;
    }
    // One more than there is room for, to tell "exactly full" from "more".
    const found = await findFilePaths({
      folders: [folder],
      include: "**/*",
      exclude: INDEX_EXCLUDE,
      maxResults: left + 1,
      isCancelled,
      git: options.git
    });
    const relative = found.map((file) => path.relative(folder, file).split(path.sep).join("/"));
    if (relative.length > left) {
      relative.length = left;
      capped = true;
    }
    total += relative.length;
    files.push(relative);
  }
  return { folders: [...folders], files, capped };
}

// One window's cache: `cached()` answers at once with what there is; `refresh()` rebuilds unless a build is running or
// the last one is fresh.
export class FileIndex {
  private current: FileList | undefined;
  private building: Promise<FileList> | undefined;
  private builtAt = 0;
  private generation = 0;
  private key = "";

  private readonly folders: () => readonly string[];
  private readonly options: IndexOptions & { freshMs?: number; now?: () => number };

  constructor(folders: () => readonly string[], options: IndexOptions & { freshMs?: number; now?: () => number } = {}) {
    this.folders = folders;
    this.options = options;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  // The cached list for the current folders (undefined until the first build, or after the folders changed).
  cached(): FileList | undefined {
    return this.current && this.key === this.folders().join("\0") ? this.current : undefined;
  }

  // Marks the list stale (a file changed, the folders changed).
  invalidate(): void {
    this.builtAt = 0;
  }

  // Starts a rebuild if the list is stale; resolves with the list once it is current.
  refresh(): Promise<FileList> {
    const key = this.folders().join("\0");
    if (this.building && this.key === key) {
      return this.building;
    }
    if (this.current && this.key === key && this.now() - this.builtAt < (this.options.freshMs ?? 2000)) {
      return Promise.resolve(this.current);
    }
    const generation = ++this.generation;
    this.key = key;
    const run = buildFileList(this.folders(), this.options, () => generation !== this.generation).then((list) => {
      if (generation === this.generation) {
        this.current = list;
        this.builtAt = this.now();
        this.building = undefined;
      }
      return list;
    }, (error) => {
      if (generation === this.generation) {
        this.building = undefined;
      }
      throw error;
    });
    this.building = run;
    return run;
  }

  // Throws away the cache and stops a build in progress (the window is closing).
  dispose(): void {
    this.generation++;
    this.current = undefined;
    this.building = undefined;
  }
}
