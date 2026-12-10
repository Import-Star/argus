// window.createTerminal and the terminal events. The processes run in the main process (node-pty); the tab and
// the terminal emulator (xterm.js) are in the window page. Wire (all prefixed "terminal."), host to main/page:
// open (page), create (main, request), write (main), kill (main), focus and close (page). From main: interacted,
// exit. From the page: viewState, closeRequest. Output and keystrokes go between main and the page directly.
import type { TerminalSpec } from "../shared/terminal.ts";
import type { Runtime } from "./runtime.ts";
import type { Tabs } from "./tabs.ts";
import { EventEmitter, TabInputTerminal } from "./types.ts";

// vscode.TerminalExitReason
const REASON_PROCESS = 2;
const REASON_USER = 3;
const REASON_EXTENSION = 4;

interface TerminalOptionsInput {
  name?: string;
  shellPath?: string;
  shellArgs?: string[] | string;
  cwd?: string | { fsPath: string };
  env?: Record<string, string | null | undefined>;
  strictEnv?: boolean;
  hideFromUser?: boolean;
  [key: string]: unknown;
}

interface TerminalRecord {
  id: string;
  terminal: any;
  tab: any;
  spec: TerminalSpec;
  // The tab exists in the page (hideFromUser ones only once they are shown).
  opened: boolean;
  gone: boolean;
}

// What createTerminal was given, as the wire spec.
export function specOf(options: TerminalOptionsInput): TerminalSpec {
  const cwd = typeof options.cwd === "string" ? options.cwd : options.cwd?.fsPath;
  return {
    name: options.name,
    cwd,
    env: options.env,
    strictEnv: options.strictEnv,
    shellPath: options.shellPath,
    shellArgs: options.shellArgs
  };
}

export function createTerminals(runtime: Runtime, tabs: Tabs, deps: { showError(message: string): void }) {
  const records = new Map<string, TerminalRecord>();
  const openEmitter = new EventEmitter<any>();
  const closeEmitter = new EventEmitter<any>();
  const activeEmitter = new EventEmitter<any>();
  const stateEmitter = new EventEmitter<any>();
  let nextId = 1;
  let active: any;

  const recordOf = (terminal: any) => [...records.values()].find((record) => record.terminal === terminal);

  function setActive(terminal: any): void {
    if (active !== terminal) {
      active = terminal;
      activeEmitter.fire(terminal);
    }
  }

  function sendOpen(record: TerminalRecord, extra: Record<string, unknown> = {}): void {
    record.opened = true;
    runtime.notify("terminal.open", { id: record.id, title: record.tab.label, active: record.tab.isActive, ...extra }, { ui: true });
  }

  // The tab goes into the strip and tabGroups.
  function reveal(record: TerminalRecord, focus: boolean): void {
    if (!record.opened) {
      tabs.track(record.tab, { saved: () => undefined, replay: () => sendOpen(record, { replay: true }) }, { activate: focus });
      sendOpen(record);
    }
    if (focus) {
      if (tabs.group.activeTab !== record.tab) {
        tabs.activate(record.tab);
      }
      runtime.notify("terminal.focus", { id: record.id }, { ui: true });
    }
  }

  function finish(record: TerminalRecord, exitStatus: { code: number | undefined; reason: number }): void {
    if (record.gone) {
      return;
    }
    record.gone = true;
    record.terminal.exitStatus = Object.freeze(exitStatus);
    records.delete(record.id);
    if (record.opened) {
      tabs.untrack(record.tab);
    }
    if (active === record.terminal) {
      const remaining = [...records.values()].filter((other) => other.opened).pop();
      setActive(remaining?.terminal);
    }
    closeEmitter.fire(record.terminal);
  }

  function createTerminal(nameOrOptions?: string | TerminalOptionsInput, shellPath?: string, shellArgs?: string[] | string): any {
    const options: TerminalOptionsInput = typeof nameOrOptions === "object" && nameOrOptions !== null ? nameOrOptions : { name: nameOrOptions, shellPath, shellArgs };
    if ("pty" in options) {
      throw new Error("ExtensionTerminalOptions (a Pseudoterminal) is not available in Argus Desktop");
    }
    const id = `terminal-${nextId++}`;
    const name = options.name || "Terminal";
    const spec = specOf(options);
    let resolveProcessId!: (pid: number | undefined) => void;
    const processId = new Promise<number | undefined>((resolve) => (resolveProcessId = resolve));
    const terminal: any = {
      name,
      processId,
      creationOptions: Object.freeze({ ...options }),
      exitStatus: undefined,
      state: Object.freeze({ isInteractedWith: false }),
      sendText(text: string, addNewLine = true) {
        if (!record.gone) {
          runtime.notify("terminal.write", { id, data: addNewLine ? `${text}\r` : text });
        }
      },
      show(preserveFocus?: boolean) {
        if (!record.gone) {
          reveal(record, !preserveFocus);
        }
      },
      hide() {},
      dispose() {
        if (!record.gone) {
          finish(record, { code: undefined, reason: REASON_EXTENSION });
          runtime.notify("terminal.close", { id }, { ui: true });
          void runtime.call("terminal.kill", { id }).catch(() => {});
        }
      }
    };
    const tab = { label: name, input: new TabInputTerminal(), group: tabs.group, isActive: false, isDirty: false, isPinned: false, isPreview: false };
    const record: TerminalRecord = { id, terminal, tab, spec, opened: false, gone: false };
    records.set(id, record);
    if (!options.hideFromUser) {
      reveal(record, false);
    }
    openEmitter.fire(terminal);
    // The page opens the tab first (same order on the wire), so output has somewhere to go.
    runtime
      .call<{ pid?: number }>("terminal.create", { id, spec }, { ui: record.opened })
      .then((result) => resolveProcessId(result?.pid))
      .catch((error) => {
        resolveProcessId(undefined);
        deps.showError(`Argus: could not start the terminal "${name}": ${error instanceof Error ? error.message : String(error)}`);
        if (!record.gone) {
          finish(record, { code: undefined, reason: REASON_PROCESS });
          runtime.notify("terminal.close", { id }, { ui: true });
        }
      });
    return terminal;
  }

  const subscriptions = [
    runtime.on("terminal.exit", (params: { id: string; code?: number }) => {
      const record = records.get(params.id);
      if (record) {
        finish(record, { code: params.code, reason: REASON_PROCESS });
      }
    }),
    runtime.on("terminal.interacted", (params: { id: string }) => {
      const record = records.get(params.id);
      if (record && !record.terminal.state.isInteractedWith) {
        record.terminal.state = Object.freeze({ isInteractedWith: true });
        stateEmitter.fire(record.terminal);
      }
    }),
    runtime.on("terminal.viewState", (params: { id: string; active: boolean }) => {
      const record = records.get(params.id);
      if (record && params.active && tabs.group.activeTab !== record.tab) {
        tabs.activate(record.tab);
      }
    }),
    runtime.on("terminal.closeRequest", (params: { id: string }) => {
      const record = records.get(params.id);
      if (record) {
        finish(record, { code: undefined, reason: REASON_USER });
        runtime.notify("terminal.close", { id: record.id }, { ui: true });
        void runtime.call("terminal.kill", { id: record.id }).catch(() => {});
      }
    })
  ];
  // A terminal's tab coming to the front makes it the active terminal; other tabs leave it as it was (VS Code's
  // terminal panel keeps its own active terminal while an editor has the focus).
  const activeSubscription = tabs.activeChanged.event((tab) => {
    const record = tab ? [...records.values()].find((candidate) => candidate.tab === tab) : undefined;
    if (record) {
      setActive(record.terminal);
    }
  });

  return {
    window: {
      createTerminal,
      get terminals() {
        return [...records.values()].map((record) => record.terminal);
      },
      get activeTerminal() {
        return active;
      },
      onDidOpenTerminal: openEmitter.event,
      onDidCloseTerminal: closeEmitter.event,
      onDidChangeActiveTerminal: activeEmitter.event,
      onDidChangeTerminalState: stateEmitter.event
    },
    // Not part of the vscode API: tests.
    count: () => records.size,
    recordOf,
    dispose(): void {
      activeSubscription.dispose();
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
      for (const emitter of [openEmitter, closeEmitter, activeEmitter, stateEmitter]) {
        emitter.dispose();
      }
    }
  };
}
