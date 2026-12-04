import { randomBytes } from "node:crypto";
import type { Runtime } from "./runtime.ts";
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
  panel: any;
  tab: any;
  events: PanelEvents;
}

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

export function createWebviews(runtime: Runtime, deps: WebviewsDeps) {
  const records = new Map<string, PanelRecord>();
  const serializers = new Map<string, { deserializeWebviewPanel(panel: unknown, state: unknown): unknown }>();
  const tabsChanged = new EventEmitter<{ opened: any[]; closed: any[]; changed: any[] }>();
  const groupsChanged = new EventEmitter<{ opened: any[]; closed: any[]; changed: any[] }>();
  const group: any = { viewColumn: 1, isActive: true, activeTab: undefined, tabs: [] };
  const tabGroups = {
    get all() {
      return [group];
    },
    get activeTabGroup() {
      return group;
    },
    onDidChangeTabs: tabsChanged.event,
    onDidChangeTabGroups: groupsChanged.event,
    async close() {
      return false;
    }
  };

  const setActive = (record: PanelRecord | undefined) => {
    const previous = group.activeTab;
    const changed = [previous, record?.tab].filter((tab, index, all) => tab && all.indexOf(tab) === index);
    for (const entry of records.values()) {
      entry.tab.isActive = entry === record;
    }
    group.activeTab = record?.tab;
    return changed;
  };

  const track = (record: PanelRecord) => {
    group.tabs.push(record.tab);
    const changed = setActive(record).filter((tab) => tab !== record.tab);
    tabsChanged.fire({ opened: [record.tab], closed: [], changed });
  };

  const untrack = (record: PanelRecord) => {
    group.tabs = group.tabs.filter((tab: unknown) => tab !== record.tab);
    if (group.activeTab === record.tab) {
      group.activeTab = group.tabs[group.tabs.length - 1];
      if (group.activeTab) {
        group.activeTab.isActive = true;
      }
    }
    tabsChanged.fire({ opened: [], closed: [record.tab], changed: group.activeTab ? [group.activeTab] : [] });
  };

  function createWebviewPanel(viewType: string, title: string, showOptions: ShowOptions, options: WebviewOptionsInput & { enableFindWidget?: boolean } = {}) {
    const id = `panel-${randomBytes(8).toString("hex")}`;
    const shown = column(showOptions);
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
    let queued: unknown[] = [];

    const wireOptions = () => ({
      enableScripts: Boolean(currentOptions.enableScripts),
      enableForms: currentOptions.enableForms ?? Boolean(currentOptions.enableScripts),
      retainContextWhenHidden: Boolean(currentOptions.retainContextWhenHidden),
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

    const record = { id, viewType, panel: undefined, tab: undefined, events: undefined } as unknown as PanelRecord;
    const panel: any = {
      viewType,
      webview,
      get title() {
        return currentTitle;
      },
      set title(value: string) {
        currentTitle = value;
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
        return { enableFindWidget: options.enableFindWidget, retainContextWhenHidden: currentOptions.retainContextWhenHidden };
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
    record.tab = { label: title, input: new TabInputWebview(viewType), group, isActive: false, isDirty: false, isPinned: false, isPreview: false };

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
          const previous = setActive(record).filter((tab) => tab !== record.tab);
          tabsChanged.fire({ opened: [], closed: [], changed: [record.tab, ...previous] });
        }
        if (changed) {
          viewStateEmitter.fire({ webviewPanel: panel });
        }
      },
      closed: () => close(false)
    };

    records.set(id, record);
    runtime.notify("webview.create", { id, viewType, title, viewColumn: shown.viewColumn, preserveFocus: shown.preserveFocus, options: wireOptions() }, { ui: true });
    track(record);
    return panel;
  }

  // The window page reports what happened to a panel.
  const subscriptions = [
    runtime.on("webview.loaded", (params: { id: string; seq: number }) => records.get(params.id)?.events.loaded(params)),
    runtime.on("webview.message", (params: { id: string; message: unknown }) => records.get(params.id)?.events.message(params.message)),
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
      return new Disposable(() => serializers.delete(viewType));
    },
    tabGroups,
    // Not part of the vscode API: the layout restore asks for these.
    serializerFor: (viewType: string) => serializers.get(viewType),
    panelIds: () => [...records.keys()],
    dispose() {
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
      tabsChanged.dispose();
      groupsChanged.dispose();
    }
  };
}

type PanelEvents = {
  loaded(message: { seq: number }): void;
  message(message: unknown): void;
  viewState(state: { active: boolean; visible: boolean }): void;
  closed(): void;
};


