// vscode.window.showOpenDialog / showSaveDialog options as Electron's dialog options.
// Electron on Windows and Linux can't show an open dialog that picks both files and folders: it shows the folder
// picker then (macOS can do both), so a request for both gets folders there.
export interface OpenParams {
  canSelectFiles?: boolean;
  canSelectFolders?: boolean;
  canSelectMany?: boolean;
  openLabel?: string;
  title?: string;
  defaultUri?: string;
  filters?: Record<string, string[]>;
}

export interface SaveParams {
  saveLabel?: string;
  title?: string;
  defaultUri?: string;
  filters?: Record<string, string[]>;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface OpenOptions {
  title?: string;
  buttonLabel?: string;
  defaultPath?: string;
  filters?: FileFilter[];
  properties: Array<"openFile" | "openDirectory" | "multiSelections" | "createDirectory">;
}

export interface SaveOptions {
  title?: string;
  buttonLabel?: string;
  defaultPath?: string;
  filters?: FileFilter[];
}

// "ts", ".ts" and "*.ts" all mean the extension ts; an empty list means every file.
export function mapFilters(filters: Record<string, string[]> | undefined): FileFilter[] | undefined {
  if (!filters) {
    return undefined;
  }
  const mapped = Object.entries(filters).map(([name, extensions]) => {
    const clean = [...new Set((extensions ?? []).map((extension) => String(extension).replace(/^\*?\./, "")).filter(Boolean))];
    return { name, extensions: clean.length > 0 ? clean : ["*"] };
  });
  return mapped.length > 0 ? mapped : undefined;
}

export function openDialogOptions(params: OpenParams, platform: string): OpenOptions {
  let files = params.canSelectFiles ?? true;
  const folders = Boolean(params.canSelectFolders);
  if (!files && !folders) {
    // VS Code shows a dialog that can pick nothing; the nearest useful thing is files.
    files = true;
  }
  const properties: OpenOptions["properties"] = [];
  const both = files && folders;
  if (folders && (!files || platform !== "darwin")) {
    properties.push("openDirectory");
  } else if (files) {
    properties.push("openFile");
  }
  if (both && platform === "darwin") {
    properties.push("openDirectory");
  }
  if (params.canSelectMany) {
    properties.push("multiSelections");
  }
  if (folders) {
    properties.push("createDirectory");
  }
  return { title: params.title, buttonLabel: params.openLabel, defaultPath: params.defaultUri, filters: mapFilters(params.filters), properties };
}

export function saveDialogOptions(params: SaveParams): SaveOptions {
  return { title: params.title, buttonLabel: params.saveLabel, defaultPath: params.defaultUri, filters: mapFilters(params.filters) };
}
