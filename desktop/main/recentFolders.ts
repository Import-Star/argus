// Recent folders (File > Open Recent) and the window bounds saved per folder. Pure helpers plus two small file stores.
import path from "node:path";
import { folderKey } from "../shared/argusUri.ts";
import { readJson, writeJsonAtomic } from "./jsonFile.ts";

export const MAX_RECENT = 10;

// `folder` moved to the front; the same folder (by file system rules) is not listed twice.
export function addRecent(list: readonly string[], folder: string, platform: string = process.platform, max = MAX_RECENT): string[] {
  const key = folderKey(folder, platform);
  return [path.resolve(folder), ...list.filter((entry) => folderKey(entry, platform) !== key)].slice(0, max);
}

export class RecentFolders {
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
  }
  list(): string[] {
    const raw = readJson<unknown>(this.file, []);
    return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
  }
  add(folder: string): string[] {
    const next = addRecent(this.list(), folder);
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
