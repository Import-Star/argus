import { randomBytes } from "node:crypto";
import type { SavedLayout, SavedTab } from "../shared/layout.ts";
import type { Runtime } from "./runtime.ts";
import { createTabs } from "./tabs.ts";
import type { Tabs } from "./tabs.ts";
import { Disposable, EventEmitter, TabInputWebview } from "./types.ts";
import type { UriType } from "./types.ts";
import { panelOrigin, toWebviewUri } from "./webviewUri.ts";

interface WebviewOptionsInput {
  enableScripts?: boolean;
  enableForms?: boolean;
  enableCommandUris?: boolean | readonly string[];
  localResourceRoots?: readonly UriType[];
  retainContextWhenHidden?: boolean;
  portMapping?: unknown;
}

type ShowOptions = number | { viewColumn: number; preserveFocus?: boolean };

export interface WebviewsDeps {
  // Folders a panel may read from when it doesn't say.
  defaultRoots(): string[];
}

interface PanelRecord {
  id: string;
  viewType: string;
  // Undefined while the tab is only a saved one that has not been restored (see restore()).
  panel: any;
  tab: any;
  events: PanelEvents;
  // The webview's latest setState value (a saved tab keeps the one it was saved with).
  state: unknown;
  // The tab's title (a saved tab has no panel to ask).
  title: string;
  // Panel options that outlive a restart (VS Code keeps them for a revived panel).
  panelOptions: { retainContextWhenHidden?: boolean; enableFindWidget?: boolean };
  // Set on a saved tab until it is restored. `wanted`: it was shown, but its serializer has not registered yet.
  saved?: { wanted: boolean };
  // Sends the panel to a (re)loaded window page again.
  replay(): void;
}

type Serializer = { deserializeWebviewPanel(panel: unknown, state: unknown): unknown };

// A saved tab whose serializer never registers (a plugin was removed, or the panel was never restorable, like the
// Welcome page) is closed after this long; plugins load asynchronously, so it waits for them first.
const SERIALIZER_WAIT_MS = 30000;

// VS Code: Active = -1, Beside = -2.
function column(showOptions: ShowOptions | undefined): { viewColumn: number; preserveFocus: boolean } {
  const raw = typeof showOptions === "number" ? showOptions : showOptions?.viewColumn ?? 1;
  return { viewColumn: raw === -2 ? 2 : raw < 1 ? 1 : raw, preserveFocus: typeof showOptions === "object" && Boolean(showOptions.preserveFocus) };
}

function iconToWire(icon: unknown): unknown {
  const asString = (value: unknown) => (value && typeof (value as UriType).toString === "function" && (value as UriType).scheme ? (value as UriType).toString() : value);
  if (icon && typeof icon === "object" && "light" in (icon as object)) {
    const { light, dark } = icon as { light: unknown; dark: unknown };
    return { light: asString(light), dark: asString(dark) };
  }
  return asString(icon);
}

export function createWebviews(runtime: Runtime, deps: WebviewsDeps, tabs: Tabs = createTabs(runtime)) {
  const records = new Map<string, PanelRecord>();
  const serializers = new Map<string, Serializer>();
  const { group, tabsChanged, tabGroups, scheduleSave } = tabs;

  // The tab entry a record registers: what the layout keeps of it, and how to send it to the page again.
  const entryOf = (record: PanelRecord) => ({
    saved: () => ({ viewType: record.viewType, title: record.title, state: record.state, options: record.panelOptions }),
    replay: () => record.replay()
  });
  const track = (record: PanelRecord) => tabs.track(record.tab, entryOf(record));
  const untrack = (record: PanelRecord) => tabs.untrack(record.tab);
  // The tab became the active one: listeners hear of it and of the tab it replaced.
  const makeActive = (record: PanelRecord) => {
    const previous = tabs.setActive(record.tab).filter((tab) => tab !== record.tab);
    tabsChanged.fire({ opened: [], closed: [], changed: [record.tab, ...previous] });
  };

  // A saved tab is restored (its serializer asked to rebuild it) only when it is first shown, as VS Code does:
  // restoring a chat starts a Claude process. A serializer that registers late (plugins load asynchronously) is
  // asked when it appears.
  function restore(record: PanelRecord): void {
    const serializer = serializers.get(record.viewType);
    if (!record.saved || record.panel) {
      return;
    }
    if (!serializer) {
      record.saved.wanted = true;
      return;
    }
    record.saved = undefined;
    const panel = populate(record, { options: { ...record.panelOptions }, shown: { viewColumn: 1, preserveFocus: false }, restored: true });
    runtime.log(`restoring ${record.viewType} tab "${record.title}"`);
    Promise.resolve()
      .then(() => serializer.deserializeWebviewPanel(panel, record.state))
      .catch((error) => {
        runtime.log(`restoring ${record.viewType} tab "${record.title}" failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
        panel.dispose();
      });
  }

  let pruneTimer: ReturnType<typeof setTimeout> | undefined;
  function pruneUnrestorable(): void {
    for (const record of [...records.values()]) {
      if (record.saved && !serializers.has(record.viewType)) {
        runtime.log(`closing saved ${record.viewType} tab "${record.title}": nothing registered to restore it`);
        runtime.notify("webview.dispose", { id: record.id }, { ui: true });
        record.events.closed();
      }
    }
  }

  // A saved tab from the last run: a real Tab object in tabGroups.all straight away (the same one on every read),
  // shown as a tab by the window page, but nothing is restored yet.
  function restoreTab(saved: SavedTab): { tab: any; entry: ReturnType<typeof entryOf> } {
    {
      const id = `panel-${randomBytes(8).toString("hex")}`;
      const record = { id, viewType: saved.viewType, panel: undefined, state: saved.state, title: saved.title, panelOptions: { ...saved.options }, saved: { wanted: false } } as unknown as PanelRecord;
      record.tab = { label: saved.title, input: new TabInputWebview(saved.viewType), group, isActive: false, isDirty: false, isPinned: false, isPreview: false };
      record.events = {
        loaded() {},
        message() {},
        state() {},
        viewState(state) {
          if (state.active) {
            makeActive(record);
            restore(record);
          }
        },
        closed() {
          records.delete(id);
          untrack(record);
        }
      };
      record.replay = () => runtime.notify("webview.create", { id, viewType: record.viewType, title: record.title, placeholder: true, replay: true, active: record.tab.isActive }, { ui: true });
      records.set(id, record);
      return { tab: record.tab, entry: entryOf(record) };
    }
  }

  // The active tab is shown first by the window page, which is its first showing: it is restored then. The page
  // gets the tabs in replay(), when it says it is ready.
  function startPruning(): void {
    if (records.size > 0) {
      pruneTimer = setTimeout(pruneUnrestorable, SERIALIZER_WAIT_MS);
      pruneTimer.unref?.();
    }
  }

  function loadLayout(layout: SavedLayout | undefined): void {
    tabs.load(layout, (saved) => (saved.kind === "editor" ? undefined : restoreTab(saved)));
    startPruning();
  }

  function createWebviewPanel(viewType: string, title: string, showOptions: ShowOptions, options: WebviewOptionsInput & { enableFindWidget?: boolean } = {}) {
    const id = `panel-${randomBytes(8).toString("hex")}`;
    const record = { id, viewType, panel: undefined, tab: undefined, events: undefined, state: undefined, title } as unknown as PanelRecord;
    return populate(record, { options, shown: column(showOptions), restored: false });
  }

  // Builds the panel for a record: a new one, or a saved tab being restored (it keeps its id and Tab object).
  function populate(record: PanelRecord, spec: { options: WebviewOptionsInput & { enableFindWidget?: boolean }; shown: { viewColumn: number; preserveFocus: boolean }; restored: boolean }) {
    const { id, viewType, title } = record;
    const { options, shown } = spec;
    const messageEmitter = new EventEmitter<unknown>();
    const disposeEmitter = new EventEmitter<void>();
    const viewStateEmitter = new EventEmitter<{ webviewPanel: unknown }>();
    let currentTitle = title;
    let currentIcon: unknown;
    let html = "";
    let seq = 0;
    let loaded = false;
    let disposed = false;
    let currentOptions: WebviewOptionsInput = { ...options };
    // Panel-level: webview.options = ... never changes it (WebviewOptions has no such field).
    const retain = Boolean(options.retainContextWhenHidden);
    record.panelOptions = { retainContextWhenHidden: retain, enableFindWidget: options.enableFindWidget };
    let queued: unknown[] = [];
    const replayHtml = () => {
      loaded = false;
      if (seq > 0) {
        runtime.notify("webview.html", { id, html, seq }, { ui: true });
      }
    };

    const wireOptions = () => ({
      enableScripts: Boolean(currentOptions.enableScripts),
      enableForms: currentOptions.enableForms ?? Boolean(currentOptions.enableScripts),
      retainContextWhenHidden: retain,
      localResourceRoots: (currentOptions.localResourceRoots ? [...currentOptions.localResourceRoots].map((root) => root.fsPath) : deps.defaultRoots())
    });

    const webview = {
      get html() {
        return html;
      },
      set html(value: string) {
        html = value;
        seq += 1;
        loaded = false;
        runtime.notify("webview.html", { id, html, seq }, { ui: true });
      },
      get options() {
        return currentOptions;
      },
      set options(value: WebviewOptionsInput) {
        currentOptions = { ...value };
        runtime.notify("webview.options", { id, options: wireOptions() }, { ui: true });
      },
      get cspSource() {
        return panelOrigin(id);
      },
      asWebviewUri: (resource: UriType) => toWebviewUri(id, resource),
      // Messages posted before the page has loaded wait for it, as in VS Code.
      async postMessage(message: unknown): Promise<boolean> {
        if (disposed) {
          return false;
        }
        if (loaded) {
          runtime.notify("webview.postMessage", { id, message }, { ui: true });
        } else {
          queued.push(message);
        }
        return true;
      },
      onDidReceiveMessage: messageEmitter.event
    };

    const panel: any = {
      viewType,
      webview,
      get title() {
        return currentTitle;
      },
      set title(value: string) {
        currentTitle = value;
        record.title = value;
        record.tab.label = value;
        runtime.notify("webview.title", { id, title: value }, { ui: true });
        tabsChanged.fire({ opened: [], closed: [], changed: [record.tab] });
      },
      get iconPath() {
        return currentIcon;
      },
      set iconPath(value: unknown) {
        currentIcon = value;
        runtime.notify("webview.icon", { id, icon: iconToWire(value) }, { ui: true });
      },
      get options() {
        return { enableFindWidget: options.enableFindWidget, retainContextWhenHidden: retain };
      },
      viewColumn: shown.viewColumn,
      active: true,
      visible: true,
      onDidChangeViewState: viewStateEmitter.event,
      onDidDispose: disposeEmitter.event,
      reveal(viewColumn?: number, preserveFocus?: boolean) {
        if (disposed) {
          return;
        }
        const next = column(viewColumn);
        panel.viewColumn = viewColumn === undefined ? panel.viewColumn : next.viewColumn;
        runtime.notify("webview.reveal", { id, viewColumn: panel.viewColumn, preserveFocus: Boolean(preserveFocus) }, { ui: true });
      },
      dispose() {
        close(true);
      }
    };
    record.panel = panel;
    record.tab ??= { label: title, input: new TabInputWebview(viewType), group, isActive: false, isDirty: false, isPinned: false, isPreview: false };

    const close = (tellShell: boolean) => {
      if (disposed) {
        return;
      }
      disposed = true;
      queued = [];
      records.delete(id);
      if (tellShell) {
        runtime.notify("webview.dispose", { id }, { ui: true });
      }
      untrack(record);
      disposeEmitter.fire();
      for (const emitter of [messageEmitter, disposeEmitter, viewStateEmitter]) {
        emitter.dispose();
      }
    };

    // Events from the window page, applied to the local copies before listeners run.
    record.events = {
      state(next: unknown) {
        record.state = next;
        scheduleSave();
      },
      loaded(message: { seq: number }) {
        if (message.seq !== seq || disposed) {
          return;
        }
        loaded = true;
        const waiting = queued;
        queued = [];
        for (const item of waiting) {
          runtime.notify("webview.postMessage", { id, message: item }, { ui: true });
        }
      },
      message: (message: unknown) => messageEmitter.fire(message),
      viewState(state: { active: boolean; visible: boolean }) {
        const changed = panel.active !== state.active || panel.visible !== state.visible;
        panel.active = state.active;
        panel.visible = state.visible;
        if (state.active) {
          makeActive(record);
        }
        if (changed) {
          viewStateEmitter.fire({ webviewPanel: panel });
        }
      },
      closed: () => close(false)
    };

    record.replay = () => {
      runtime.notify("webview.create", { id, viewType, title: currentTitle, viewColumn: panel.viewColumn, options: wireOptions(), replay: true, active: record.tab.isActive, state: record.state }, { ui: true });
      replayHtml();
      if (currentIcon !== undefined) {
        runtime.notify("webview.icon", { id, icon: iconToWire(currentIcon) }, { ui: true });
      }
    };
    records.set(id, record);
    runtime.notify("webview.create", { id, viewType, title, viewColumn: shown.viewColumn, preserveFocus: shown.preserveFocus, options: wireOptions(), restored: spec.restored, state: record.state }, { ui: true });
    if (spec.restored) {
      // Its Tab is already in the group; it was made active by being shown.
      tabsChanged.fire({ opened: [], closed: [], changed: [record.tab] });
    } else {
      track(record);
    }
    return panel;
  }

  // The window page reports what happened to a panel.
  const subscriptions = [
    runtime.on("webview.loaded", (params: { id: string; seq: number }) => records.get(params.id)?.events.loaded(params)),
    runtime.on("webview.message", (params: { id: string; message: unknown }) => records.get(params.id)?.events.message(params.message)),
    runtime.on("webview.state", (params: { id: string; state: unknown }) => records.get(params.id)?.events.state(params.state)),
    runtime.on("webview.viewState", (params: { id: string; active: boolean; visible: boolean }) => records.get(params.id)?.events.viewState(params)),
    runtime.on("webview.closed", (params: { id: string }) => records.get(params.id)?.events.closed())
  ];

  return {
    createWebviewPanel,
    registerWebviewPanelSerializer(viewType: string, serializer: { deserializeWebviewPanel(panel: unknown, state: unknown): unknown }) {
      if (serializers.has(viewType)) {
        throw new Error(`Serializer for '${viewType}' already registered`);
      }
      serializers.set(viewType, serializer);
      for (const record of [...records.values()]) {
        if (record.saved?.wanted && record.viewType === viewType) {
          restore(record);
        }
      }
      return new Disposable(() => serializers.delete(viewType));
    },
    loadLayout,
    restoreTab,
    startPruning,
    tabs,
    replay: () => tabs.replay(),
    layoutSnapshot: tabs.snapshot,
    saveLayout: tabs.saveLayout,
    tabGroups,
    // Not part of the vscode API: the layout restore asks for these.
    serializerFor: (viewType: string) => serializers.get(viewType),
    panelIds: () => [...records.keys()],
    pruneUnrestorable,
    dispose() {
      clearTimeout(pruneTimer);
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
      tabs.dispose();
    }
  };
}

type PanelEvents = {
  state(state: unknown): void;
  loaded(message: { seq: number }): void;
  message(message: unknown): void;
  viewState(state: { active: boolean; visible: boolean }): void;
  closed(): void;
};


