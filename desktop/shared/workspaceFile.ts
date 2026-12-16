// VS Code's .code-workspace files: JSONC with { folders: [{ path, name? }], settings: {} }. Relative folder paths are
// relative to the folder the file is in. Reading, writing single keys (comments and layout survive, like the settings
// editor) and the key a workspace's saved layout and state are stored under. Node side only (it uses `path`), free of
// Electron, so it is unit-tested directly.
import { createHash } from "node:crypto";
import path from "node:path";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { URI } from "vscode-uri";
import { folderKey } from "./argusUri.ts";

export const WORKSPACE_EXTENSION = ".code-workspace";

export const isWorkspaceFile = (file: string): boolean => /\.code-workspace$/i.test(file);

export interface WorkspaceFolderEntry {
  // Absolute, normalised.
  path: string;
  // The name the file gives the folder (shown instead of the folder's own name).
  name?: string;
  // The path as the file writes it (relative or absolute), so saving an unchanged entry leaves the text as it was.
  raw: string;
}

export interface ParsedWorkspace {
  folders: WorkspaceFolderEntry[];
  settings: Record<string, unknown>;
}

const FORMAT = { insertSpaces: true, tabSize: 2, eol: "\n" };

// The folders and settings of a workspace file, or undefined when the text is not valid JSONC or not an object.
// Entries without a usable path are skipped; the same folder twice (by file system rules) counts once.
export function parseWorkspaceFile(text: string, file: string, platform: string = process.platform): ParsedWorkspace | undefined {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length > 0 || !value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const { folders: rawFolders, settings } = value as { folders?: unknown; settings?: unknown };
  const base = path.dirname(file);
  const folders: WorkspaceFolderEntry[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(rawFolders) ? rawFolders : []) {
    const entry = typeof item === "string" ? { path: item } : (item as { path?: unknown; uri?: unknown; name?: unknown } | null);
    if (!entry || typeof entry !== "object") {
      continue;
    }
    let raw: string | undefined;
    let absolute: string | undefined;
    if (typeof entry.path === "string" && entry.path.trim()) {
      raw = entry.path;
      absolute = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(base, raw);
    } else if (typeof (entry as { uri?: unknown }).uri === "string") {
      const uri = URI.parse((entry as { uri: string }).uri);
      if (uri.scheme === "file") {
        raw = uri.fsPath;
        absolute = path.normalize(uri.fsPath);
      }
    }
    if (!raw || !absolute) {
      continue;
    }
    const key = folderKey(absolute, platform);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const name = (entry as { name?: unknown }).name;
    folders.push({ path: absolute, raw, ...(typeof name === "string" && name.trim() ? { name } : {}) });
  }
  return { folders, settings: settings && typeof settings === "object" && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {} };
}

// Folders that exist and ones that do not (a workspace keeps working when one folder was deleted).
export function splitMissing(folders: readonly WorkspaceFolderEntry[], exists: (folder: string) => boolean): { present: WorkspaceFolderEntry[]; missing: WorkspaceFolderEntry[] } {
  return { present: folders.filter((folder) => exists(folder.path)), missing: folders.filter((folder) => !exists(folder.path)) };
}

// How a folder is written into a workspace file: relative (with forward slashes) when it is inside the folder the
// file is in, else absolute.
export function pathForFile(file: string, folder: string): string {
  const relative = path.relative(path.dirname(file), folder);
  if (relative === "") {
    return ".";
  }
  if (!relative.startsWith("..") && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join("/");
  }
  return folder.split(path.sep).join("/");
}

// With `relative` set (a saved workspace whose path was relative, an untitled workspace, a one-folder window being saved
// with Save As, or a folder newly added to a saved workspace) a folder outside the file's folder
// is still written relative ("../x") when it is on the same drive, as VS Code does when it saves a workspace elsewhere.
type FolderOut = { path: string; name?: string; raw?: string; relative?: boolean };
const toJson = (file: string, folder: FolderOut) => {
  let written: string;
  // A raw path is kept as written, except an absolute one when the workspace is written relative: untitled and
  // one-folder windows hold absolute paths, which must not leak into the file.
  const keepRaw = folder.raw !== undefined && folder.raw !== "" && !(folder.relative && path.isAbsolute(folder.raw));
  if (keepRaw && folder.raw && path.resolve(path.dirname(file), folder.raw) === path.resolve(folder.path)) {
    written = folder.raw;
  } else {
    const up = folder.relative ? path.relative(path.dirname(file), folder.path) : "";
    written = up && !path.isAbsolute(up) ? up.split(path.sep).join("/") : pathForFile(file, folder.path);
  }
  return folder.name ? { path: written, name: folder.name } : { path: written };
};

// A new workspace file's text.
export function formatWorkspaceFile(file: string, folders: ReadonlyArray<FolderOut>, settings: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ folders: folders.map((folder) => toJson(file, folder)), settings }, null, 2)}\n`;
}

const finish = (text: string) => (text.endsWith("\n") ? text : `${text}\n`);

// Folder items with a non-file uri (a vscode-remote:// folder for WSL, SSH or a container), with their place in the
// list. They are kept when the list is saved, so a file shared with VS Code keeps its remote folders. Items with no
// usable path or uri, and duplicates, are not kept: they are dropped on save, as VS Code drops them.
function opaqueFolderItems(source: string): Array<{ index: number; item: unknown }> {
  const value = parse(source, [], { allowTrailingComma: true }) as { folders?: unknown } | undefined;
  const list = value && typeof value === "object" && Array.isArray(value.folders) ? value.folders : [];
  const found: Array<{ index: number; item: unknown }> = [];
  list.forEach((item, index) => {
    const entry = typeof item === "string" ? { path: item } : (item as { path?: unknown; uri?: unknown } | null);
    if (!entry || typeof entry !== "object") {
      return;
    }
    const hasPath = typeof entry.path === "string" && entry.path.trim() !== "";
    const fileUri = typeof entry.uri === "string" && URI.parse(entry.uri).scheme === "file";
    if (!hasPath && !fileUri && typeof entry.uri === "string") {
      found.push({ index, item });
    }
  });
  return found;
}

// The text with its "folders" list replaced; everything else, comments included, stays as it was. Folders of another
// kind (remote ones) stay where they were in the list.
export function editWorkspaceFolders(text: string, file: string, folders: ReadonlyArray<FolderOut>): string {
  const source = text.trim() === "" ? "{}" : text;
  const next: unknown[] = folders.map((folder) => toJson(file, folder));
  for (const { index, item } of opaqueFolderItems(source)) {
    next.splice(Math.min(index, next.length), 0, item);
  }
  return finish(applyEdits(source, modify(source, ["folders"], next, { formattingOptions: FORMAT })));
}

// The text with one key of "settings" set (or, with undefined, removed).
export function editWorkspaceSetting(text: string, key: string, value: unknown): string {
  const source = text.trim() === "" ? "{}" : text;
  return finish(applyEdits(source, modify(source, ["settings", key], value, { formattingOptions: FORMAT })));
}

// What the window's saved layout, workspace state and bounds are stored under: the workspace file's path, folded to
// lower case where the file system is case-insensitive (the same rule as a folder's key).
export function workspaceKey(file: string | undefined, platform: string = process.platform): string {
  return createHash("sha256").update(file ? folderKey(file, platform) : "").digest("hex").slice(0, 16);
}

// The name VS Code gives an unsaved workspace.
export const UNTITLED_WORKSPACE = "Untitled (Workspace)";

// "<file name without extension> (Workspace)", or "Untitled (Workspace)".
export function workspaceName(file: string | undefined, untitled: boolean): string {
  if (!file || untitled) {
    return UNTITLED_WORKSPACE;
  }
  const base = path.basename(file).replace(/\.code-workspace$/i, "");
  return `${base} (Workspace)`;
}
