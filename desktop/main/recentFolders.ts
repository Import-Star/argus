// The recent list (File > Open Recent, the start screen) and the window bounds saved per folder. Two small file stores.
import { addRecent, parseRecent, removeRecent } from "../shared/recentList.ts";
import type { RecentEntry } from "../shared/folders.ts";
import { readJson, writeJsonAtomic } from "./jsonFile.ts";

export class RecentFolders {
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
  }
  // Folders and workspace files, newest first.
  entries(): RecentEntry[] {
    return parseRecent(readJson<unknown>(this.file, []));
  }
  // Just the folders.
  list(): string[] {
    return this.entries().filter((entry) => entry.kind === "folder").map((entry) => entry.path);
  }
  add(file: string, kind: RecentEntry["kind"] = "folder"): RecentEntry[] {
    const next = addRecent(this.entries(), { kind, path: file });
    writeJsonAtomic(this.file, next);
    return next;
  }
  remove(file: string): RecentEntry[] {
    const next = removeRecent(this.entries(), file);
    writeJsonAtomic(this.file, next);
    return next;
  }
  clear(): void {
    writeJsonAtomic(this.file, []);
  }
}

export interface SavedBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function parseBounds(raw: unknown): SavedBounds | undefined {
  const value = raw as Partial<SavedBounds> | undefined;
  if (!value || !finite(value.width) || !finite(value.height) || value.width < 300 || value.height < 200) {
    return undefined;
  }
  const bounds: SavedBounds = { width: Math.round(value.width), height: Math.round(value.height) };
  if (finite(value.x) && finite(value.y)) {
    bounds.x = Math.round(value.x);
    bounds.y = Math.round(value.y);
  }
  if (value.maximized === true) {
    bounds.maximized = true;
  }
  return bounds;
}

// The position is dropped when the window would not be reachable on any screen now (a monitor was unplugged).
export function fitBounds(bounds: SavedBounds, displays: readonly Area[]): SavedBounds {
  if (bounds.x === undefined || bounds.y === undefined) {
    return bounds;
  }
  const { x, y } = bounds;
  const visible = displays.some((area) => x + 100 <= area.x + area.width && x + bounds.width - 100 >= area.x && y >= area.y - 10 && y + 50 <= area.y + area.height);
  if (visible) {
    return bounds;
  }
  const { x: _x, y: _y, ...size } = bounds;
  return size;
}

export class BoundsStore {
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
  }
  load(key: string): SavedBounds | undefined {
    const all = readJson<Record<string, unknown>>(this.file, {});
    return parseBounds(all[key]);
  }
  save(key: string, bounds: SavedBounds): void {
    const all = readJson<Record<string, unknown>>(this.file, {});
    all[key] = bounds;
    writeJsonAtomic(this.file, all);
  }
}
