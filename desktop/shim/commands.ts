import type { Runtime } from "./runtime.ts";
import { Disposable } from "./types.ts";

export interface CommandRegistry {
  registerCommand(command: string, callback: (...args: any[]) => unknown, thisArg?: unknown): Disposable;
  registerTextEditorCommand(command: string, callback: (...args: any[]) => unknown, thisArg?: unknown): Disposable;
  executeCommand<T = unknown>(command: string, ...rest: unknown[]): Promise<T>;
  getCommands(filterInternal?: boolean): Promise<string[]>;
  // Not part of the vscode API: the host asks which commands exist (for the command palette).
  registeredCommands(): string[];
  // Not part of the vscode API: context keys set with executeCommand("setContext", key, value).
  contextKeys(): Record<string, unknown>;
}

// Commands registered in this extension host run here. Anything else (VS Code's own commands such as
// workbench.action.openSettings) is the main process's to answer, which rejects the ones it doesn't know, as
// VS Code does.
export function createCommands(runtime: Runtime): CommandRegistry {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const context = new Map<string, unknown>();
  const registerCommand = (command: string, callback: (...args: any[]) => unknown, thisArg?: unknown) => {
    if (handlers.has(command)) {
      throw new Error(`command '${command}' already exists`);
    }
    handlers.set(command, thisArg ? callback.bind(thisArg) : callback);
    runtime.notify("commands.changed", { commands: [...handlers.keys()] });
    return new Disposable(() => {
      handlers.delete(command);
      runtime.notify("commands.changed", { commands: [...handlers.keys()] });
    });
  };
  return {
    registerCommand,
    registerTextEditorCommand: registerCommand,
    async executeCommand<T>(command: string, ...rest: unknown[]): Promise<T> {
      // The one built-in command that is answered here: it only feeds the `when` clauses of the window page.
      if (command === "setContext") {
        const [key, value] = rest as [string, unknown];
        context.set(key, value);
        runtime.notify("context.set", { key, value }, { ui: true });
        return undefined as T;
      }
      const handler = handlers.get(command);
      if (handler) {
        return (await handler(...rest)) as T;
      }
      return runtime.call<T>("command.execute", { command, args: rest });
    },
    async getCommands() {
      return [...handlers.keys()];
    },
    registeredCommands: () => [...handlers.keys()],
    contextKeys: () => Object.fromEntries(context)
  };
}
