import fs from "node:fs/promises";
import path from "node:path";
import { createConfiguration, defaultsFrom } from "./config.ts";
import type { Configuration } from "./config.ts";
import type { Runtime, ShimInit } from "./runtime.ts";
import { EventEmitter, Uri } from "./types.ts";
import type { UriType } from "./types.ts";

export interface WorkspaceFolder {
  uri: UriType;
  name: string;
  index: number;
}

export interface WorkspaceHandle {
  workspace: Record<string, unknown>;
  configuration: Configuration;
  // Not part of the vscode API.
  applyFolders(folders: string[]): void;
  folderPaths(): string[];
  dispose(): void;
}

export function createWorkspace(runtime: Runtime, init: Pick<ShimInit, "folders" | "packageJSON" | "settings">): WorkspaceHandle {
  let folders: WorkspaceFolder[] = [];
  const foldersEmitter = new EventEmitter<{ added: WorkspaceFolder[]; removed: WorkspaceFolder[] }>();
  const saveEmitter = new EventEmitter<unknown>();
  const toFolders = (paths: string[]) => paths.map((folder, index) => ({ uri: Uri.file(folder), name: path.basename(folder), index }));
  folders = toFolders(init.folders);
  const configuration = createConfiguration(runtime, defaultsFrom(init.packageJSON), init.settings, () => folders.length > 0);

  const workspace: Record<string, unknown> = {
    get workspaceFolders() {
      // undefined, not empty, when nothing is open (as VS Code).
      return folders.length > 0 ? folders : undefined;
    },
    get name() {
      return folders[0]?.name;
    },
    get rootPath() {
      return folders[0]?.uri.fsPath;
    },
    isTrusted: true,
    getWorkspaceFolder: (uri: UriType) => folders.find((folder) => uri.fsPath === folder.uri.fsPath || uri.fsPath.startsWith(folder.uri.fsPath + path.sep)),
    asRelativePath(pathOrUri: string | UriType, includeWorkspaceFolder?: boolean) {
      const fsPath = typeof pathOrUri === "string" ? pathOrUri : pathOrUri.fsPath;
      const folder = folders.find((entry) => fsPath === entry.uri.fsPath || fsPath.startsWith(entry.uri.fsPath + path.sep));
      if (!folder) {
        return fsPath;
      }
      const relative = path.relative(folder.uri.fsPath, fsPath).split(path.sep).join("/");
      return includeWorkspaceFolder && folders.length > 1 ? `${folder.name}/${relative}` : relative;
    },
    onDidChangeWorkspaceFolders: foldersEmitter.event,
    getConfiguration: configuration.getConfiguration,
    onDidChangeConfiguration: configuration.onDidChangeConfiguration,
    onDidSaveTextDocument: saveEmitter.event,
    fs: {
      async writeFile(uri: UriType, content: Uint8Array) {
        await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
        await fs.writeFile(uri.fsPath, content);
      },
      async readFile(uri: UriType) {
        return new Uint8Array(await fs.readFile(uri.fsPath));
      },
      async createDirectory(uri: UriType) {
        await fs.mkdir(uri.fsPath, { recursive: true });
      },
      async delete(uri: UriType, options?: { recursive?: boolean }) {
        await fs.rm(uri.fsPath, { recursive: Boolean(options?.recursive), force: false });
      }
    },

    // Placeholders until the editor and file search arrive (see implemented.json "stubbed").
    async findFiles() {
      runtime.log("vscode.workspace.findFiles is a placeholder in this version of Argus Desktop (returns no files)");
      return [];
    },
    async openTextDocument(uriOrPath: UriType | string) {
      runtime.log("vscode.workspace.openTextDocument is a placeholder in this version of Argus Desktop (reads the file only)");
      const uri = typeof uriOrPath === "string" ? Uri.file(uriOrPath) : uriOrPath;
      const text = await fs.readFile(uri.fsPath, "utf8");
      return { uri, fileName: uri.fsPath, languageId: "plaintext", isDirty: false, isClosed: false, version: 1, getText: () => text, lineCount: text.split("\n").length };
    }
  };

  return {
    workspace,
    configuration,
    applyFolders(next) {
      const before = folders;
      folders = toFolders(next);
      const same = (a: WorkspaceFolder, b: WorkspaceFolder) => a.uri.fsPath === b.uri.fsPath;
      const added = folders.filter((folder) => !before.some((old) => same(old, folder)));
      const removed = before.filter((old) => !folders.some((folder) => same(old, folder)));
      if (added.length > 0 || removed.length > 0) {
        foldersEmitter.fire({ added, removed });
      }
    },
    folderPaths: () => folders.map((folder) => folder.uri.fsPath),
    dispose() {
      configuration.dispose();
      foldersEmitter.dispose();
      saveEmitter.dispose();
    }
  };
}
