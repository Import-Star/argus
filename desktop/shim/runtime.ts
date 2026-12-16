// What the shim needs from whoever hosts it (the extension host process, or a test). The shim never talks to
// Electron directly.
import type { SavedLayout } from "../shared/layout.ts";
import type { IDisposable } from "./types.ts";

export interface CallOptions {
  // The call is for the window page: it waits until the page has said it is ready.
  ui?: boolean;
}

export interface Runtime {
  // Asks the main process (or the window page when ui is set) and waits for the answer.
  call<T = unknown>(method: string, params?: unknown, options?: CallOptions): Promise<T>;
  // Tells the other side without waiting.
  notify(method: string, params?: unknown, options?: CallOptions): void;
  // Handles an event pushed from the other side.
  on(name: string, handler: (params: any) => void): IDisposable;
  // Diagnostics: goes to the Argus Desktop log.
  log(message: string): void;
}

// What the main process tells a new extension host before it loads the extension.
export interface ShimInit {
  extensionRoot: string;
  packageJSON: Record<string, any>;
  userDataDir: string;
  // Not running from an installed/packed app: the extension is in Development mode.
  unpackaged: boolean;
  folders: string[];
  // The name each folder shows (a .code-workspace file can rename them), in the same order.
  folderNames?: string[];
  // The .code-workspace file the window is on and its name; absent in a window on one folder or none.
  workspaceFile?: string;
  workspaceName?: string;
  // Flat settings maps keyed by full setting name ("argus.usage.enabled"), per scope. `folders`: each folder's own
  // settings, only in a window on a .code-workspace file.
  settings: { user: Record<string, unknown>; workspace: Record<string, unknown>; folders?: Record<string, Record<string, unknown>> };
  globalState: Record<string, unknown>;
  workspaceState: Record<string, unknown>;
  focused: boolean;
  // The tabs this window had open when it last closed.
  layout?: SavedLayout;
  // vscode.ColorThemeKind: 1 light, 2 dark.
  themeKind: number;
}

// A runtime for unit tests that need none: calls fail, events never come.
export const nullRuntime: Runtime = {
  call: () => Promise.reject(new Error("no host attached")),
  notify: () => {},
  on: () => ({ dispose() {} }),
  log: () => {}
};
