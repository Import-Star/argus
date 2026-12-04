import type { SavedLayout } from "../shared/layout.ts";
import type { Runtime } from "./runtime.ts";
import { rewriteArgusUri } from "../shared/argusUri.ts";
import { Disposable, EventEmitter, Uri } from "./types.ts";
import type { UriType } from "./types.ts";
import { createEditors } from "./editors.ts";
import { createTabs } from "./tabs.ts";
import { createWebviews } from "./webviews.ts";
import type { WebviewsDeps } from "./webviews.ts";
import { createProgress } from "./progress.ts";
import { createQuickInput } from "./quickInput.ts";
import { createStatusBar } from "./statusBar.ts";
import { createTrees } from "./tree.ts";

type Severity = "info" | "warning" | "error";

interface MessageItem {
  title: string;
  isCloseAffordance?: boolean;
}

// showInformationMessage(message, [options], ...items): items are strings or MessageItem objects, and the
// promise resolves to the caller's own item, not a copy.
async function showMessage(runtime: Runtime, severity: Severity, message: string, rest: unknown[]): Promise<unknown> {
  const first = rest[0];
  const options = typeof first === "object" && first !== null && !("title" in first) ? (first as { modal?: boolean; detail?: string }) : undefined;
  const items = (options ? rest.slice(1) : rest) as Array<string | MessageItem>;
  const wire = items.map((item, handle) => ({ handle, title: typeof item === "string" ? item : item.title, isCloseAffordance: typeof item === "object" && Boolean(item.isCloseAffordance) }));
  const picked = await runtime.call<number | undefined>("ui.showMessage", { severity, message, modal: Boolean(options?.modal), detail: options?.detail, items: wire }, { ui: true });
  return picked === undefined || picked === null ? undefined : items[picked];
}

function createOutputChannel(runtime: Runtime, name: string) {
  let disposed = false;
  const send = (text: string, newline: boolean) => {
    if (!disposed) {
      runtime.notify("log.append", { channel: name, text: newline ? `${text}\n` : text });
    }
  };
  return {
    name,
    append: (value: string) => send(value, false),
    appendLine: (value: string) => send(value, true),
    replace(value: string) {
      runtime.notify("log.replace", { channel: name, text: value });
    },
    clear() {
      runtime.notify("log.replace", { channel: name, text: "" });
    },
    show() {
      runtime.notify("log.show", { channel: name }, { ui: true });
    },
    hide() {},
    dispose() {
      disposed = true;
    }
  };
}

export interface WindowState {
  focused: boolean;
  active: boolean;
}

export interface WindowHandle {
  window: Record<string, unknown>;
  // Not part of the vscode API: the host feeds these in.
  applyFocus(focused: boolean): void;
  deliverUri(uri: string): void;
  webviews: ReturnType<typeof createWebviews>;
  editors: ReturnType<typeof createEditors>;
  // The window page (re)loaded: send what it should show again.
  resend(): void;
  dispose(): void;
}

// UI that arrives in later desktop phases is stubbed here: it never throws, says so in the log, and where a
// person would expect something to happen, shows a toast.
export interface WindowDeps {
  // Runs a command in this host (a status bar click, a menu button), reporting a failure as an error message.
  run(command: string, args: unknown[]): void;
  workspaceFolders(): ReadonlyArray<{ name: string; uri: { fsPath: string } }> | undefined;
  // Files under this folder (the installed app) open read-only; undefined while running from source.
  readOnlyRoot?: string;
}

export function createWindow(runtime: Runtime, init: { focused: boolean; themeKind: number; layout?: SavedLayout }, webviewDeps: WebviewsDeps, deps: WindowDeps): WindowHandle {
  const logStub = (() => {
    const seen = new Set<string>();
    return (name: string) => {
      if (!seen.has(name)) {
        seen.add(name);
        runtime.log(`vscode.window.${name} is a placeholder in this version of Argus Desktop`);
      }
    };
  })();
  const toast = (message: string) => void showMessage(runtime, "info", message, []).catch(() => {});
  const focusEmitter = new EventEmitter<WindowState>();
  const closeTerminal = new EventEmitter<unknown>();
  const themeEmitter = new EventEmitter<unknown>();
  const state: WindowState = { focused: init.focused, active: init.focused };
  const activeColorTheme = { kind: init.themeKind };
  const tabs = createTabs(runtime);
  const webviews = createWebviews(runtime, webviewDeps, tabs);
  const editors = createEditors(runtime, tabs, {
    readOnlyRoot: deps.readOnlyRoot,
    workspaceFolders: () => (deps.workspaceFolders() ?? []).map((folder) => folder.uri.fsPath),
    showError: (message) => void showMessage(runtime, "error", message, []).catch(() => {})
  });
  // The tabs of the last run, in their saved order, whatever they are.
  tabs.load(init.layout, (saved) => (saved.kind === "editor" ? editors.restoreTab(saved) : webviews.restoreTab(saved)));
  webviews.startPruning();
  void editors.loadRestored();
  let uriHandler: { handleUri(uri: UriType): unknown } | undefined;

  const statusBar = createStatusBar(runtime, deps.run);
  const trees = createTrees(runtime, deps.run);
  const quickInput = createQuickInput(runtime, deps.workspaceFolders);
  const withProgress = createProgress(runtime);

  const window: Record<string, unknown> = {
    get state() {
      return state;
    },
    onDidChangeWindowState: focusEmitter.event,
    get activeColorTheme() {
      return activeColorTheme;
    },
    onDidChangeActiveColorTheme: themeEmitter.event,
    onDidCloseTerminal: closeTerminal.event,
    tabGroups: tabs.tabGroups,
    createWebviewPanel: webviews.createWebviewPanel,
    registerWebviewPanelSerializer: webviews.registerWebviewPanelSerializer,
    showInformationMessage: (message: string, ...rest: unknown[]) => showMessage(runtime, "info", message, rest),
    showWarningMessage: (message: string, ...rest: unknown[]) => showMessage(runtime, "warning", message, rest),
    showErrorMessage: (message: string, ...rest: unknown[]) => showMessage(runtime, "error", message, rest),
    createOutputChannel: (name: string) => createOutputChannel(runtime, name),
    registerUriHandler(handler: { handleUri(uri: UriType): unknown }) {
      uriHandler = handler;
      return new Disposable(() => {
        if (uriHandler === handler) {
          uriHandler = undefined;
        }
      });
    },
    async showOpenDialog(options?: { defaultUri?: UriType; canSelectFiles?: boolean; canSelectFolders?: boolean; canSelectMany?: boolean; openLabel?: string; title?: string; filters?: unknown }) {
      const paths = await runtime.call<string[] | undefined>("dialog.open", { ...options, defaultUri: options?.defaultUri?.fsPath }, { ui: true });
      return paths?.map((entry) => Uri.file(entry));
    },
    async showSaveDialog(options?: { defaultUri?: UriType; saveLabel?: string; title?: string; filters?: unknown }) {
      const picked = await runtime.call<string | undefined>("dialog.save", { ...options, defaultUri: options?.defaultUri?.fsPath }, { ui: true });
      return picked ? Uri.file(picked) : undefined;
    },

    createStatusBarItem: statusBar.createStatusBarItem,
    createTreeView: trees.createTreeView,
    registerTreeDataProvider: trees.registerTreeDataProvider,
    showQuickPick: quickInput.showQuickPick,
    createQuickPick: quickInput.createQuickPick,
    showInputBox: quickInput.showInputBox,
    showWorkspaceFolderPick: quickInput.showWorkspaceFolderPick,
    withProgress,

    // Placeholders, replaced in a later phase (see desktop/shim/implemented.json "stubbed").
    createTerminal(options?: { name?: string } | string) {
      logStub("createTerminal");
      toast("Terminals are not available yet in Argus Desktop.");
      const name = typeof options === "string" ? options : options?.name ?? "terminal";
      return {
        name,
        processId: Promise.resolve(undefined),
        creationOptions: {},
        exitStatus: undefined,
        state: { isInteractedWith: false },
        sendText() {},
        show() {},
        hide() {},
        dispose() {}
      };
    }
  };

  // Getters (activeTextEditor, ...) must stay getters.
  Object.defineProperties(window, Object.getOwnPropertyDescriptors(editors.window));

  return {
    window,
    webviews,
    editors,
    applyFocus(focused) {
      if (state.focused === focused) {
        return;
      }
      state.focused = focused;
      state.active = focused;
      focusEmitter.fire({ ...state });
    },
    deliverUri(raw) {
      if (!uriHandler) {
        runtime.log(`argus: no URI handler registered for ${raw}`);
        return;
      }
      // argus://new-agent?x parses with an empty path; the extension looks for "/new-agent".
      const uri = Uri.parse(rewriteArgusUri(raw) ?? raw);
      void Promise.resolve(uriHandler.handleUri(uri)).catch((error) => runtime.log(`uri handler: ${error}`));
    },
    resend() {
      for (const item of statusBar.snapshot()) {
        runtime.notify("statusbar.set", item, { ui: true });
      }
      for (const view of trees.snapshot()) {
        runtime.notify("tree.register", view, { ui: true });
      }
      tabs.replay();
    },
    dispose() {
      editors.dispose();
      webviews.dispose();
      statusBar.dispose();
      trees.dispose();
      quickInput.dispose();
      for (const emitter of [focusEmitter, closeTerminal, themeEmitter]) {
        emitter.dispose();
      }
    }
  };
}
