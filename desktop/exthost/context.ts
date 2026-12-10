import fs from "node:fs";
import path from "node:path";
import type { Shim } from "../shim/index.ts";
import type { ShimInit } from "../shim/runtime.ts";
import { Uri } from "../shim/types.ts";

// vscode.ExtensionMode: Production 1, Development 2, Test 3.
export function buildContext(shim: Shim, init: ShimInit, vscode: Record<string, any>) {
  const extensionUri = Uri.file(init.extensionRoot);
  const globalStoragePath = path.join(init.userDataDir, "globalStorage", `${init.packageJSON.publisher}.${init.packageJSON.name}`);
  const mode = init.unpackaged ? vscode.ExtensionMode.Development : vscode.ExtensionMode.Production;
  const extension = {
    id: `${init.packageJSON.publisher}.${init.packageJSON.name}`,
    extensionUri,
    extensionPath: init.extensionRoot,
    isActive: true,
    packageJSON: init.packageJSON,
    extensionKind: 1,
    exports: undefined as unknown,
    activate: async () => extension.exports
  };
  return {
    subscriptions: [] as Array<{ dispose(): unknown }>,
    extension,
    extensionMode: mode,
    extensionPath: init.extensionRoot,
    extensionUri,
    globalStorageUri: Uri.file(globalStoragePath),
    globalStoragePath,
    storageUri: undefined,
    storagePath: undefined,
    logUri: Uri.file(path.join(init.userDataDir, "logs")),
    logPath: path.join(init.userDataDir, "logs"),
    globalState: shim.globalState,
    workspaceState: shim.workspaceState,
    secrets: shim.secrets,
    environmentVariableCollection: undefined,
    asAbsolutePath: (relative: string) => path.join(init.extensionRoot, relative),
    // Lets the extension create its storage folder lazily, as VS Code does for it.
    ensureGlobalStorage: () => fs.mkdirSync(globalStoragePath, { recursive: true })
  };
}
