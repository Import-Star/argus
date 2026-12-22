// Builds THE vscode object for one extension host: every namespace and class @types/vscode declares, with what
// the shim doesn't implement failing clearly (see missing.ts). The same object serves the extension, the chat
// bundle and plugins, so `instanceof` checks work across them.
import { createCommands } from "./commands.ts";
import type { CommandRegistry } from "./commands.ts";
import type { Configuration } from "./config.ts";
import { createEnv } from "./env.ts";
import { createLogOnce, missingClass, namespaceProxy } from "./missing.ts";
import type { NamespaceApi } from "./missing.ts";
import type { Runtime, ShimInit } from "./runtime.ts";
import { createMemento, createSecrets } from "./storage.ts";
import type { Memento, SecretStorage } from "./storage.ts";
import { implementedClasses, setListenerErrorReporter } from "./types.ts";
import api from "./vscodeApi.json" with { type: "json" };
import { createWindow } from "./window.ts";
import { createWorkspace } from "./workspace.ts";
import type { FolderSpec } from "./workspace.ts";

const declared = api as unknown as { namespaces: Record<string, NamespaceApi>; classes: string[]; enums: Record<string, Record<string, number>>; variables: string[] };

export interface Shim {
  // The module `require("vscode")` returns.
  vscode: Record<string, unknown>;
  commands: CommandRegistry;
  configuration: Configuration;
  globalState: Memento;
  workspaceState: Memento;
  secrets: SecretStorage;
  window: ReturnType<typeof createWindow>;
  workspace: ReturnType<typeof createWorkspace>;
  dispose(): void;
}

export const VSCODE_VERSION = "1.90.0";

export function createShim(runtime: Runtime, init: ShimInit): Shim {
  const logOnce = createLogOnce((message) => runtime.log(message));
  setListenerErrorReporter((error) => runtime.log(`listener threw: ${error instanceof Error ? error.stack ?? error.message : String(error)}`));

  const commands = createCommands(runtime);
  const workspace = createWorkspace(runtime, init);
  const window = createWindow(
    runtime,
    init,
    { defaultRoots: () => [init.extensionRoot, ...workspace.folderPaths()] },
    {
      run: (command, args) => runCommand(command, args),
      workspaceFolders: () => workspace.workspace.workspaceFolders as ReadonlyArray<{ name: string; uri: { fsPath: string } }> | undefined,
      // Packaged apps are read-only to the person (an installed app's own files); source runs can edit the repo.
      readOnlyRoot: init.unpackaged ? undefined : init.extensionRoot
    }
  );
  // A command started by the window page (palette, menu, status bar): a failure is shown, not just logged.
  function runCommand(command: string, args: unknown[]): void {
    commands.executeCommand(command, ...args).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      runtime.log(`command ${command}: ${message}`);
      void (window.window.showErrorMessage as (message: string) => Promise<unknown>)(`Argus: ${message}`);
    });
  }
  // The document events and openTextDocument belong with the editors; getters (textDocuments) stay getters.
  Object.defineProperties(workspace.workspace, Object.getOwnPropertyDescriptors(window.editors.workspace));
  const env = createEnv(runtime, init);
  const global = createMemento(runtime, "global", init.globalState);
  const local = createMemento(runtime, "workspace", init.workspaceState);
  const secrets = createSecrets(runtime);

  const subscriptions = [
    runtime.on("window.focus", (params: { focused: boolean }) => window.applyFocus(params.focused)),
    runtime.on("settings.changed", (params: { user: Record<string, unknown>; workspace: Record<string, unknown>; folders?: Record<string, Record<string, unknown>> }) => workspace.configuration.applyRemote(params)),
    runtime.on("folders.changed", (params: FolderSpec) => workspace.applyFolders(params)),
    runtime.on("state.changed", (params: { scope: "global" | "workspace"; key: string; value: unknown }) => (params.scope === "global" ? global : local).applyRemote(params.key, params.value)),
    runtime.on("uri.open", (params: { uri: string }) => window.deliverUri(params.uri)),
    runtime.on("command.run", (params: { command: string; args?: unknown[] }) => runCommand(params.command, params.args ?? [])),
    runtime.on("shell.ready", () => {
      window.resend();
      for (const [key, value] of Object.entries(commands.contextKeys())) {
        runtime.notify("context.set", { key, value }, { ui: true });
      }
    })
  ];

  const implementations: Record<string, Record<string, unknown>> = {
    commands: commands as unknown as Record<string, unknown>,
    window: window.window,
    workspace: workspace.workspace,
    env: env.env,
    // Argus Desktop loads no other extensions, so there are no theme extensions to read.
    extensions: { all: [], getExtension: () => undefined, onDidChange: () => ({ dispose() {} }) }
  };

  const vscode: Record<string, unknown> = { version: VSCODE_VERSION };
  for (const [name, namespace] of Object.entries(declared.namespaces)) {
    vscode[name] = namespaceProxy(name, implementations[name] ?? {}, namespace, logOnce);
  }
  for (const name of declared.classes) {
    vscode[name] = (implementedClasses as Record<string, unknown>)[name] ?? missingClass(name, logOnce);
  }
  for (const [name, members] of Object.entries(declared.enums)) {
    vscode[name] = Object.freeze(buildEnum(members));
  }

  return {
    vscode,
    commands,
    configuration: workspace.configuration,
    globalState: global.memento,
    workspaceState: local.memento,
    secrets: secrets.secrets,
    window,
    workspace,
    dispose() {
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
      window.dispose();
      workspace.dispose();
      env.dispose();
      secrets.disposable.dispose();
    }
  };
}

// TypeScript enums are objects with both directions: Name -> value and value -> Name.
function buildEnum(members: Record<string, number>): Record<string, string | number> {
  const result: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(members)) {
    result[name] = value;
    result[value] = name;
  }
  return result;
}
