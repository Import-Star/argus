// Folders in the window page and the main process: the recent list entries, the window title, the label of the
// current folder, and how opening a folder is decided (focus the window that has it, reuse this one, or ask).
// Pure and free of Node modules (the window page bundles it), so it is unit-tested without Electron.

// A folder, or a .code-workspace file (kept in the list so the file format does not change when workspaces arrive).
export interface RecentEntry {
  kind: "folder" | "workspace";
  path: string;
}

// The last part of a path in either separator style; the whole path for a root.
export function baseName(file: string): string {
  const trimmed = file.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || file;
}

// The name shown for a recent entry: the last part of the path (a workspace file loses its extension).
export function recentName(entry: RecentEntry): string {
  const base = baseName(entry.path);
  return entry.kind === "workspace" ? base.replace(/\.code-workspace$/i, "") : base;
}

// The name of what the window has open, for the sidebar header: "No folder" when nothing is.
export function folderLabel(folder: string | undefined): string {
  return folder ? baseName(folder) : "No folder";
}

// "<folder> - Argus Desktop" (as VS Code titles its windows); the product name alone with no folder.
export function windowTitle(productName: string, folder: string | undefined): string {
  return folder ? `${folderLabel(folder)} - ${productName}` : productName;
}

// The same for a label already worked out ("my (Workspace)"): "<label> - Argus Desktop", or the product name alone.
export function windowTitleFor(productName: string, label: string | undefined): string {
  return label ? `${label} - ${productName}` : productName;
}

export type OpenSetting = "ask" | "currentWindow" | "newWindow";

export function openSetting(value: unknown): OpenSetting {
  return value === "currentWindow" || value === "newWindow" ? value : "ask";
}

export type OpenDecision = "focus" | "current" | "new" | "ask";

// How a folder the user picked is opened. `existing`: a window already has it. `explicitNew`: Ctrl/Cmd-click or the
// "open in new window" button. A window with no folder is always reused; one with a folder follows the setting.
export function decideOpen(input: { existing: boolean; fromHasFolder: boolean; explicitNew: boolean; setting: OpenSetting }): OpenDecision {
  if (input.existing) {
    return "focus";
  }
  if (input.explicitNew) {
    return "new";
  }
  if (!input.fromHasFolder) {
    return "current";
  }
  return input.setting === "currentWindow" ? "current" : input.setting === "newWindow" ? "new" : "ask";
}

// The file manager's name on this OS, for "Reveal in File Explorer".
export function revealLabel(platform: string): string {
  return platform === "darwin" ? "Reveal in Finder" : platform === "win32" ? "Reveal in File Explorer" : "Reveal in File Manager";
}
