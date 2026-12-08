import fs from "node:fs/promises";
import path from "node:path";
import { createConfiguration, defaultsFrom } from "./config.ts";
import type { Configuration } from "./config.ts";
import type { Runtime, ShimInit } from "./runtime.ts";
import { findFilePaths } from "./findFiles.ts";
import type { GlobInput } from "./findFiles.ts";
import { EventEmitter, Uri } from "./types.ts";
import type { UriType } from "./types.ts";

export interface WorkspaceFolder {
  uri: UriType;
  name: string;
  index: number;
}

// What the main process says the window has open.
export interface FolderSpec {
  folders: string[];
  // The name each folder shows (a .code-workspace file can rename them); the folder's own name where absent.
  folderNames?: string[];
  // The .code-workspace file the window is on, and its name ("my (Workspace)"); none for a single folder.
  workspaceFile?: string;
  workspaceName?: string;
}

export interface WorkspaceHandle {
  workspace: Record<string, unknown>;
  configuration: Configuration;
  // Not part of the vscode API.
  applyFolders(spec: FolderSpec): void;
  folderPaths(): string[];
  dispose(): void;
}

export function createWorkspace(runtime: Runtime, init: Pick<ShimInit, "folders" | "folderNames" | "workspaceFile" | "workspaceName" | "packageJSON" | "settings">): WorkspaceHandle {
  let folders: WorkspaceFolder[] = [];
  const foldersEmitter = new EventEmitter<{ added: WorkspaceFolder[]; removed: WorkspaceFolder[] }>();
  let workspaceFile = init.workspaceFile;
  let workspaceName = init.workspaceName;
  const toFolders = (paths: string[], names?: string[]) => paths.map((folder, index) => ({ uri: Uri.file(folder), name: names?.[index] || path.basename(folder), index }));
  folders = toFolders(init.folders, init.folderNames);
  const configuration = createConfiguration(runtime, defaultsFrom(init.packageJSON), init.settings, () => folders.length > 0);

  const workspace: Record<string, unknown> = {
    get workspaceFolders() {
      // undefined, not empty, when nothing is open (as VS Code).
      return folders.length > 0 ? folders : undefined;
    },
    get name() {
      // The workspace file's name when the window is on one, else the folder's.
      return workspaceName ?? folders[0]?.name;
    },
    get workspaceFile() {
      return workspaceFile ? Uri.file(workspaceFile) : undefined;
    },
    get rootPath() {
      return folders[0]?.uri.fsPath;
    },
    isTrusted: true,
    getWorkspaceFolder: (uri: UriType) => folders.find((folder) => uri.fsPath === folder.uri.fsPath || uri.fsPath.startsWith(folder.uri.fsPath + path.sep)),
    asRelativePath(pathOrUri: string | UriType, includeWorkspaceFolder?: boolean) {
      // A path string is compared the way the folders' own paths are (a Windows drive letter in either case).
      const fsPath = typeof pathOrUri === "string" ? (path.isAbsolute(pathOrUri) ? Uri.file(pathOrUri).fsPath : pathOrUri) : pathOrUri.fsPath;
      const folder = folders.find((entry) => fsPath === entry.uri.fsPath || fsPath.startsWith(entry.uri.fsPath + path.sep));
      if (!folder) {
        return fsPath;
      }
      const relative = path.relative(folder.uri.fsPath, fsPath).split(path.sep).join("/");
      // As in VS Code, the folder's name is included by default when there are several folders.
      return (includeWorkspaceFolder ?? folders.length > 1) && relative ? `${folder.name}/${relative}` : relative;
    },
    onDidChangeWorkspaceFolders: foldersEmitter.event,
    getConfiguration: configuration.getConfiguration,
    onDidChangeConfiguration: configuration.onDidChangeConfiguration,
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

    async findFiles(include: GlobInput, exclude?: GlobInput | null, maxResults?: number, token?: { isCancellationRequested: boolean }) {
      const found = await findFilePaths({
        folders: folders.map((folder) => folder.uri.fsPath),
        include,
        exclude,
        maxResults,
        isCancelled: () => Boolean(token?.isCancellationRequested),
        onSource: (root, source) => runtime.log(`findFiles in ${root}: ${source}`)
      });
      return found.map((file) => Uri.file(file));
    }
  };

  return {
    workspace,
    configuration,
    applyFolders(spec) {
      const before = folders;
      folders = toFolders(spec.folders, spec.folderNames);
      workspaceFile = spec.workspaceFile;
      workspaceName = spec.workspaceName;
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
    }
  };
}
