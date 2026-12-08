// Go to File (Ctrl/Cmd+P): a quick pick over the files of every folder of the window. Main builds and caches the list
// (main/fileIndex.ts) and sends it as `files.list` (the cached one at once, the rebuilt one when it is done); the
// matching and ranking happen here as the user types (shared/fuzzy.ts). "file:line" opens the file at that line.
import { baseOf, dirOf, parseFileQuery, rankFiles } from "../shared/fuzzy.ts";
import type { FileEntry, FileHit } from "../shared/fuzzy.ts";
import { shellActions } from "./actions.ts";
import { sendEvent } from "./bridge.ts";
import { openShellPick, refreshShellPick } from "./quickinput.tsx";
import { state } from "./store.ts";
import type { QuickItem } from "./store.ts";

const ID = "quick-open";
// What is shown at most: the box narrows it down as the user types.
const SHOWN = 200;

interface FileData {
  folders: string[];
  files: string[][];
  capped: boolean;
  cap: number;
  recent: string[];
}

let data: FileData | undefined;
let sequence = 0;
// The flat list of `data`, and what each shown handle opens.
let entries: FileEntry[] = [];
let targets = new Map<number, { file: string } | { hint: true }>();

const caseless = () => state.platform === "win32" || state.platform === "darwin";
const slashes = (file: string) => file.replace(/\\/g, "/");
const keyOf = (file: string) => (caseless() ? slashes(file).toLowerCase() : slashes(file));
const folderName = (folder: string) => baseOf(slashes(folder).replace(/\/+$/, "")) || folder;

function absolute(folder: string, relative: string): string {
  return state.platform === "win32" ? `${folder.replace(/[\\/]+$/, "")}\\${relative.replace(/\//g, "\\")}` : `${folder.replace(/\/+$/, "")}/${relative}`;
}

// The folder (and the path under it) of an absolute file, if it is inside one of the folders.
function inside(file: string, folders: string[]): FileEntry | undefined {
  const key = keyOf(file);
  for (let index = 0; index < folders.length; index++) {
    const root = keyOf(folders[index]).replace(/\/+$/, "");
    if (key.startsWith(`${root}/`)) {
      return { folder: index, path: slashes(file).slice(root.length + 1) };
    }
  }
  return undefined;
}

// The files of the list plus the recent ones that are outside every folder (folder -1: `path` is the whole path).
let pooled: { data: FileData | undefined; entries: FileEntry[]; result: { entries: FileEntry[]; recentRank: (entry: FileEntry) => number | undefined } } | undefined;
function allEntries(): { entries: FileEntry[]; recentRank: (entry: FileEntry) => number | undefined } {
  // The same list for the same data (so a longer query can narrow the last one).
  if (pooled && pooled.data === data && pooled.entries === entries) {
    return pooled.result;
  }
  const result = buildEntries();
  pooled = { data, entries, result };
  return result;
}

function buildEntries(): { entries: FileEntry[]; recentRank: (entry: FileEntry) => number | undefined } {
  const folders = data?.folders ?? [];
  const rank = new Map<string, number>();
  const outside: FileEntry[] = [];
  (data?.recent ?? []).forEach((file, index) => {
    const own = inside(file, folders);
    rank.set(own ? `${own.folder}\0${own.path}` : keyOf(file), index);
    if (!own) {
      outside.push({ folder: -1, path: slashes(file) });
    }
  });
  return { entries: [...entries, ...outside], recentRank: (entry) => rank.get(entry.folder < 0 ? keyOf(entry.path) : `${entry.folder}\0${entry.path}`) };
}

function itemFor(hit: FileHit, handle: number): QuickItem {
  const { entry } = hit;
  const folders = data?.folders ?? [];
  const multi = folders.length > 1;
  const name = baseOf(entry.path);
  const dir = dirOf(entry.path);
  let description = dir;
  let offset = 0;
  if (entry.folder < 0) {
    description = dir;
  } else if (multi) {
    const prefix = folderName(folders[entry.folder]);
    description = dir ? `${prefix}/${dir}` : prefix;
    offset = prefix.length + 1;
  }
  targets.set(handle, { file: entry.folder < 0 ? entry.path : absolute(folders[entry.folder], entry.path) });
  return {
    handle,
    label: name,
    description,
    alwaysShow: true,
    icon: { id: "file" },
    labelRanges: hit.nameRanges.length ? hit.nameRanges : undefined,
    descriptionRanges: hit.dirRanges.length ? hit.dirRanges.map(([a, b]) => [a + offset, b + offset] as [number, number]) : undefined
  };
}

let narrowing: { pool: FileEntry[]; needle: string; matched: FileEntry[] } | undefined;

function search(value: string): QuickItem[] {
  targets = new Map();
  const items: QuickItem[] = [];
  let handle = 0;
  const folders = data?.folders ?? [];
  const { query } = parseFileQuery(value);
  // The hint leads an empty box; once something is typed it follows the hits, so Enter opens the first hit.
  const hint = () => {
    if (folders.length === 0) {
      targets.set(handle, { hint: true });
      items.push({ handle: handle++, label: "Open a folder to search all its files...", alwaysShow: true, icon: { id: "folder-opened" } });
    }
  };
  if (!query) {
    hint();
  }
  const { entries: pool, recentRank } = allEntries();
  if (!query) {
    narrowing = undefined;
    const recent = (data?.recent ?? []).map((file): FileEntry => inside(file, folders) ?? { folder: -1, path: slashes(file) });
    if (recent.length) {
      items.push({ handle: handle++, label: "recently opened", separator: true } as QuickItem);
      for (const entry of recent) {
        items.push(itemFor({ entry, score: 0, nameRanges: [], dirRanges: [] }, handle++));
      }
    }
    const seen = new Set(recent.map((entry) => `${entry.folder}\0${entry.path}`));
    const rest = pool.filter((entry) => entry.folder >= 0 && !seen.has(`${entry.folder}\0${entry.path}`)).slice(0, Math.max(0, SHOWN - recent.length));
    if (rest.length) {
      items.push({ handle: handle++, label: "file results", separator: true } as QuickItem);
      for (const entry of rest) {
        items.push(itemFor({ entry, score: 0, nameRanges: [], dirRanges: [] }, handle++));
      }
    }
    return items;
  }
  // Typing more of the same query can only keep files that already matched, so it starts from those.
  const needle = query.replace(/\s+/g, "").toLowerCase();
  const narrowed = narrowing && narrowing.pool === pool && needle.startsWith(narrowing.needle) ? narrowing.matched : pool;
  let matched: FileEntry[] = [];
  const ranked = rankFiles(query, narrowed, { limit: SHOWN, recent: recentRank, matched: (found) => (matched = found) });
  narrowing = { pool, needle, matched };
  for (const hit of ranked) {
    items.push(itemFor(hit, handle++));
  }
  hint();
  return items;
}

function placeholder(): string {
  if (!data) {
    return "Search files by name (type file:line to go to a line)";
  }
  if (data.folders.length === 0) {
    return "No folder is open: showing recently opened files";
  }
  return data.capped ? `Search files by name (only the first ${data.cap.toLocaleString("en-GB")} files are listed)` : "Search files by name (type file:line to go to a line)";
}

export function openQuickOpen(): void {
  sequence++;
  narrowing = undefined;
  sendEvent("files.request", { seq: sequence });
  openShellPick({
    id: ID,
    placeholder: placeholder(),
    items: search(""),
    pick: {
      accept: (handle, { value }) => {
        const target = targets.get(handle);
        if (!target) {
          return;
        }
        if ("hint" in target) {
          sendEvent("folders.pick", {});
          return;
        }
        const { line, column } = parseFileQuery(value);
        sendEvent("command.run", { command: "argus.desktop.openInEditor", args: line ? [target.file, line, column ?? 1] : [target.file] });
      },
      search
    }
  });
  // Until the (re)built list arrives the box shows the old one, with the busy bar.
  refreshShellPick(ID, { busy: true });
}

// files.list from main.
export function handleQuickOpenEvent(name: string, params: any): boolean {
  if (name !== "files.list") {
    return false;
  }
  if (params.seq !== sequence) {
    return true;
  }
  data = { folders: params.folders ?? [], files: params.files ?? [], capped: Boolean(params.capped), cap: Number(params.cap) || 0, recent: params.recent ?? [] };
  entries = data.files.flatMap((list, folder) => list.map((path) => ({ folder, path })));
  refreshShellPick(ID, { placeholder: placeholder(), busy: Boolean(params.building) });
  return true;
}

shellActions.set("argus.desktop.quickOpen", openQuickOpen);
