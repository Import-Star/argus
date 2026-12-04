import type { Runtime } from "./runtime.ts";
import { Disposable, EventEmitter, Uri } from "./types.ts";
import type { UriType } from "./types.ts";
import { createWebviews } from "./webviews.ts";
import type { WebviewsDeps } from "./webviews.ts";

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
  dispose(): void;
}

// UI that arrives in later desktop phases is stubbed here: it never throws, says so in the log, and where a
// person would expect something to happen, shows a toast.
export function createWindow(runtime: Runtime, init: { focused: boolean; themeKind: number }, webviewDeps: WebviewsDeps): WindowHandle {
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
  const webviews = createWebviews(runtime, webviewDeps);
  let uriHandler: { handleUri(uri: UriType): unknown } | undefined;

  const hiddenEmitters: EventEmitter<unknown>[] = [];
  const stubEvent = () => {
    const emitter = new EventEmitter<unknown>();
    hiddenEmitters.push(emitter);
    return emitter;
  };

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
    tabGroups: webviews.tabGroups,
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

    // Placeholders, replaced in later phases (see desktop/shim/implemented.json "stubbed").
    createStatusBarItem() {
      logStub("createStatusBarItem");
      const item = { alignment: 1, priority: undefined, text: "", tooltip: undefined, command: undefined, backgroundColor: undefined, color: undefined, name: undefined, accessibilityInformation: undefined, id: "stub" };
      return { ...item, show() {}, hide() {}, dispose() {} };
    },
    createTreeView() {
      logStub("createTreeView");
      const emitters = { expand: stubEvent(), collapse: stubEvent(), selection: stubEvent(), visibility: stubEvent(), checkbox: stubEvent() };
      return {
        selection: [],
        visible: false,
        badge: undefined,
        title: undefined,
        description: undefined,
        message: undefined,
        onDidExpandElement: emitters.expand.event,
        onDidCollapseElement: emitters.collapse.event,
        onDidChangeSelection: emitters.selection.event,
        onDidChangeVisibility: emitters.visibility.event,
        onDidChangeCheckboxState: emitters.checkbox.event,
        async reveal() {},
        dispose() {}
      };
    },
    async showQuickPick() {
      logStub("showQuickPick");
      return undefined;
    },
    async showInputBox() {
      logStub("showInputBox");
      return undefined;
    },
    createQuickPick() {
      logStub("createQuickPick");
      const accept = new EventEmitter<void>();
      const hide = new EventEmitter<void>();
      const triggerButton = new EventEmitter<unknown>();
      const change = new EventEmitter<string>();
      const changeSelection = new EventEmitter<unknown[]>();
      const changeActive = new EventEmitter<unknown[]>();
      const pick: Record<string, unknown> = {
        value: "",
        placeholder: undefined,
        title: undefined,
        step: undefined,
        totalSteps: undefined,
        enabled: true,
        busy: false,
        ignoreFocusOut: false,
        canSelectMany: false,
        matchOnDescription: false,
        matchOnDetail: false,
        items: [],
        activeItems: [],
        selectedItems: [],
        buttons: [],
        onDidAccept: accept.event,
        onDidHide: hide.event,
        onDidTriggerButton: triggerButton.event,
        onDidChangeValue: change.event,
        onDidChangeSelection: changeSelection.event,
        onDidChangeActive: changeActive.event,
        // Whoever waits on the picker is released straight away, as if it was cancelled.
        show() {
          setTimeout(() => hide.fire(), 0);
        },
        hide() {
          hide.fire();
        },
        dispose() {
          for (const emitter of [accept, hide, triggerButton, change, changeSelection, changeActive]) {
            emitter.dispose();
          }
        }
      };
      return pick;
    },
    async showWorkspaceFolderPick() {
      logStub("showWorkspaceFolderPick");
      return undefined;
    },
    async withProgress<T>(_options: unknown, task: (progress: { report(value: unknown): void }, token: unknown) => T | PromiseLike<T>): Promise<T> {
      logStub("withProgress");
      const token = { isCancellationRequested: false, onCancellationRequested: stubEvent().event };
      return task({ report() {} }, token);
    },
    async showTextDocument(documentOrUri: { uri?: UriType } | UriType) {
      logStub("showTextDocument");
      const uri = "fsPath" in documentOrUri ? documentOrUri : documentOrUri.uri;
      toast(`The editor is not available yet in Argus Desktop. ${uri?.fsPath ?? ""}`.trim());
      return undefined;
    },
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

  return {
    window,
    webviews,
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
      let uri = Uri.parse(raw);
      if (uri.path === "" && uri.authority) {
        uri = uri.with({ authority: "", path: `/${uri.authority}` });
      }
      void Promise.resolve(uriHandler.handleUri(uri)).catch((error) => runtime.log(`uri handler: ${error}`));
    },
    dispose() {
      webviews.dispose();
      for (const emitter of [focusEmitter, closeTerminal, themeEmitter, ...hiddenEmitters]) {
        emitter.dispose();
      }
    }
  };
}
