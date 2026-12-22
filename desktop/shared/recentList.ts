// The recent list's rules (File > Open Recent, the start screen): parsing the file, adding and removing. Node side only.
import path from "node:path";
import { folderKey } from "./argusUri.ts";
import type { RecentEntry } from "./folders.ts";

export const MAX_RECENT = 10;

// What recentFolders.json holds: objects, or plain strings (the first version wrote only folders).
export function parseRecent(raw: unknown): RecentEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const entries: RecentEntry[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item) {
      entries.push({ kind: "folder", path: item });
    } else if (item && typeof item === "object") {
      const { kind, path: file } = item as Partial<RecentEntry>;
      if ((kind === "folder" || kind === "workspace") && typeof file === "string" && file) {
        entries.push({ kind, path: file });
      }
    }
  }
  return entries;
}

const sameEntry = (a: RecentEntry, b: RecentEntry, platform: string) => a.kind === b.kind && folderKey(a.path, platform) === folderKey(b.path, platform);

// `entry` moved to the front; the same folder (by file system rules) is not listed twice.
export function addRecent(list: readonly RecentEntry[], entry: RecentEntry, platform: string = process.platform, max = MAX_RECENT): RecentEntry[] {
  const next: RecentEntry = { kind: entry.kind, path: path.resolve(entry.path) };
  return [next, ...list.filter((existing) => !sameEntry(existing, next, platform))].slice(0, max);
}

export function removeRecent(list: readonly RecentEntry[], file: string, platform: string = process.platform): RecentEntry[] {
  const key = folderKey(file, platform);
  return list.filter((entry) => folderKey(entry.path, platform) !== key);
}


export const MAX_RECENT_FILES = 40;

// The files Go to File lists first: absolute paths, newest first, each once (compared the way the file system does).
export function addRecentFile(list: readonly string[], file: string, platform: string = process.platform, max = MAX_RECENT_FILES): string[] {
  const next = path.resolve(file);
  const key = folderKey(next, platform);
  return [next, ...list.filter((existing) => folderKey(existing, platform) !== key)].slice(0, max);
}

export function parseRecentFiles(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((file): file is string => typeof file === "string" && path.isAbsolute(file)) : [];
}
