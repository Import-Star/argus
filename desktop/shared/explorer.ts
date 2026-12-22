// The Explorer file tree in the sidebar: what a directory listing looks like, how it is sorted, the default exclude
// list, name checks for New File / Rename, and the tree model the window page draws (lazy: a folder's children are
// asked for when it is first opened). No Electron or DOM here, so node --test covers it.

export interface DirEntry {
  name: string;
  dir: boolean;
  // Ignored by git (shown dimmed).
  ignored?: boolean;
}

// What the Explorer hides by default (argus.desktop.explorer.exclude), as globs on the path under the folder.
export const DEFAULT_EXPLORER_EXCLUDE = ["**/.git", "**/.hg", "**/.svn", "**/.DS_Store", "**/Thumbs.db", "**/node_modules"];

// The setting's value as a list of globs (anything unusable gives the default; an empty list hides nothing).
export function parseExclude(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_EXPLORER_EXCLUDE];
  }
  return raw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "").map((entry) => entry.trim());
}

// Folders first, then files; each group by name without regard to case (numbers in order: file2 before file10).
export function sortEntries<T extends DirEntry>(entries: readonly T[]): T[] {
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  return [...entries].sort((a, b) => (a.dir === b.dir ? collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.dir ? -1 : 1));
}

// Why a name can't be used for a new file, folder or rename (undefined: fine). One name, not a path.
export function validateName(name: string, windows = false): string | undefined {
  if (!name.trim()) {
    return "A name is required.";
  }
  if (name === "." || name === "..") {
    return `"${name}" is not a valid name.`;
  }
  if (/[\\/]/.test(name)) {
    return "A name can't contain / or \\.";
  }
  if (/[<>:"|?*\u0000-\u001f]/.test(name)) {
    return 'A name can\'t contain any of < > : " | ? *.';
  }
  if (/[. ]$/.test(name) && windows) {
    return "A name can't end with a dot or a space on Windows.";
  }
  return undefined;
}

export interface ExplorerRow {
  path: string;
  name: string;
  depth: number;
  dir: boolean;
  root: boolean;
  open: boolean;
  loading: boolean;
  ignored: boolean;
  // The row is an input: a new file or folder is being named, or this one is being renamed.
  editing?: "new-file" | "new-folder" | "rename";
  // An error listing the folder (shown instead of children).
  error?: string;
}

export type EditMode = "new-file" | "new-folder" | "rename";
export type ListResult = DirEntry[] | { error: string };

const slashes = (file: string) => file.replace(/\\/g, "/").replace(/\/+$/, "");

export class ExplorerModel {
  roots: string[] = [];
  readonly expanded = new Set<string>();
  readonly children = new Map<string, DirEntry[]>();
  readonly errors = new Map<string, string>();
  private readonly loading = new Set<string>();
  private readonly stale = new Set<string>();
  edit: { mode: EditMode; path: string } | undefined;

  private readonly list: (dir: string) => Promise<ListResult>;
  private readonly onChange: () => void;
  private readonly separator: string;
  private readonly caseless: boolean;

  constructor(list: (dir: string) => Promise<ListResult>, onChange: () => void, options: { separator?: string; caseless?: boolean } = {}) {
    this.list = list;
    this.onChange = onChange;
    this.separator = options.separator ?? "/";
    this.caseless = options.caseless ?? false;
  }

  join(dir: string, name: string): string {
    return `${dir.replace(/[\\/]+$/, "")}${this.separator}${name}`;
  }

  private key(file: string): string {
    const value = slashes(file);
    return this.caseless ? value.toLowerCase() : value;
  }

  // The folder of the window changed: keep what is still under a root, drop the rest.
  setRoots(roots: string[]): void {
    const same = roots.length === this.roots.length && roots.every((root, index) => this.key(root) === this.key(this.roots[index]));
    this.roots = [...roots];
    if (!same) {
      this.children.clear();
      this.errors.clear();
      this.loading.clear();
      this.edit = undefined;
      const keep = [...this.expanded].filter((dir) => this.rootOf(dir) !== undefined);
      this.expanded.clear();
      keep.forEach((dir) => this.expanded.add(dir));
      this.loadExpanded();
    }
    this.onChange();
  }

  private loadExpanded(): void {
    for (const root of this.roots) {
      if (this.isRootExpanded(root)) {
        void this.load(root);
      }
    }
    for (const dir of this.expanded) {
      void this.load(dir);
    }
  }

  // With one folder its children are the top level (no row for the folder itself).
  private get bare(): boolean {
    return this.roots.length === 1;
  }

  private isRootExpanded(root: string): boolean {
    return this.bare || this.expanded.has(root);
  }

  rootOf(file: string): string | undefined {
    const key = this.key(file);
    return this.roots.find((root) => key === this.key(root) || key.startsWith(`${this.key(root)}/`));
  }

  // Collapses every folder.
  collapseAll(): void {
    this.expanded.clear();
    this.onChange();
  }

  // Asks for a folder's entries (once; `force` asks again, after a change on disk).
  async load(dir: string, force = false): Promise<void> {
    if (this.loading.has(dir)) {
      // A listing under way may have been read before the change: list again when it lands.
      if (force) {
        this.stale.add(dir);
      }
      return;
    }
    if (!force && this.children.has(dir)) {
      return;
    }
    this.loading.add(dir);
    this.onChange();
    const result = await this.list(dir);
    this.loading.delete(dir);
    if (this.stale.delete(dir)) {
      await this.load(dir, true);
      return;
    }
    this.apply(dir, result);
  }

  apply(dir: string, result: ListResult): void {
    if (Array.isArray(result)) {
      this.children.set(dir, sortEntries(result));
      this.errors.delete(dir);
    } else {
      this.children.delete(dir);
      this.errors.set(dir, result.error);
    }
    this.onChange();
  }

  // The exclude list changed (or the page wants a fresh look): list everything on screen again.
  reload(): void {
    this.children.clear();
    this.errors.clear();
    this.loadExpanded();
    this.onChange();
  }

  async toggle(dir: string, open?: boolean): Promise<void> {
    const want = open ?? !this.expanded.has(dir);
    if (want) {
      // A folder that was collapsed is not watched, so what it lists may be stale: list it again (the old rows stay until then).
      const stale = !this.expanded.has(dir) && this.children.has(dir);
      this.expanded.add(dir);
      await this.load(dir, stale);
    } else {
      this.expanded.delete(dir);
    }
    this.onChange();
  }

  // The file's path as the tree writes it (the root as the window names it, so a drive letter's case matches).
  canonical(file: string): string {
    const root = this.rootOf(file);
    if (!root) {
      return file;
    }
    return slashes(file).slice(slashes(root).length).split("/").filter(Boolean).reduce((dir, part) => this.join(dir, part), root);
  }

  // Opens every folder above a file (loading them), so its row exists. False: the file is not under a root.
  async reveal(file: string): Promise<boolean> {
    const root = this.rootOf(file);
    if (!root) {
      return false;
    }
    const parts = slashes(file).slice(slashes(root).length).split("/").filter(Boolean);
    let current = root;
    if (!this.bare) {
      await this.toggle(root, true);
    } else {
      await this.load(root);
    }
    for (const part of parts.slice(0, -1)) {
      current = this.join(current, part);
      await this.toggle(current, true);
    }
    return true;
  }

  // A directory changed on disk: list it again if it is on screen.
  changedOnDisk(dir: string): void {
    const key = this.key(dir);
    const shown = [...this.children.keys()].find((candidate) => this.key(candidate) === key);
    if (shown) {
      void this.load(shown, true);
    }
  }

  // A file or folder was renamed: open folders on and under it keep their place under the new path.
  renamed(from: string, to: string): void {
    const fromKey = this.key(from);
    const under = (dir: string): string | undefined => {
      const key = this.key(dir);
      return key === fromKey || key.startsWith(`${fromKey}/`) ? dir.slice(from.length) : undefined;
    };
    const moved: string[] = [];
    for (const dir of [...this.expanded]) {
      const rest = under(dir);
      if (rest !== undefined) {
        this.expanded.delete(dir);
        this.expanded.add(to + rest);
        moved.push(to + rest);
      }
    }
    for (const dir of [...this.children.keys()]) {
      if (under(dir) !== undefined) {
        this.children.delete(dir);
        this.errors.delete(dir);
      }
    }
    moved.forEach((dir) => void this.load(dir));
    this.onChange();
  }

  // The folders that are open and listed: what main should watch.
  watched(): string[] {
    return [...this.children.keys()].filter((dir) => this.expanded.has(dir) || this.roots.includes(dir));
  }

  startEdit(mode: EditMode, file: string): void {
    this.edit = { mode, path: file };
    this.onChange();
  }

  endEdit(): void {
    if (this.edit) {
      this.edit = undefined;
      this.onChange();
    }
  }

  // The rows to draw, top to bottom.
  rows(): ExplorerRow[] {
    const out: ExplorerRow[] = [];
    const walk = (dir: string, depth: number) => {
      if (this.edit && (this.edit.mode === "new-file" || this.edit.mode === "new-folder") && this.key(this.edit.path) === this.key(dir)) {
        out.push({ path: this.join(dir, ""), name: "", depth, dir: this.edit.mode === "new-folder", root: false, open: false, loading: false, ignored: false, editing: this.edit.mode });
      }
      for (const entry of this.children.get(dir) ?? []) {
        const full = this.join(dir, entry.name);
        const open = entry.dir && this.expanded.has(full);
        const renaming = this.edit?.mode === "rename" && this.key(this.edit.path) === this.key(full);
        out.push({ path: full, name: entry.name, depth, dir: entry.dir, root: false, open, loading: this.loading.has(full), ignored: Boolean(entry.ignored), editing: renaming ? "rename" : undefined, error: this.errors.get(full) });
        if (open) {
          walk(full, depth + 1);
        }
      }
    };
    for (const root of this.roots) {
      if (this.bare) {
        walk(root, 0);
        const error = this.errors.get(root);
        if (error) {
          out.push({ path: root, name: error, depth: 0, dir: false, root: true, open: false, loading: false, ignored: false, error });
        }
      } else {
        const open = this.expanded.has(root);
        out.push({ path: root, name: slashes(root).split("/").pop() || root, depth: 0, dir: true, root: true, open, loading: this.loading.has(root), ignored: false, error: this.errors.get(root) });
        if (open) {
          walk(root, 1);
        }
      }
    }
    return out;
  }
}
