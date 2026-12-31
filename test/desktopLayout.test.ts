import assert from "node:assert/strict";
import { defaultTheme } from "../desktop/shared/theme.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseLayout } from "../desktop/shared/layout.ts";
import { mergeDesktopPackage, desktopDefaults } from "../desktop/shared/desktopPackage.ts";
import { LayoutStore } from "../desktop/main/layoutStore.ts";
import { attentionCount, trayMenu, trayTooltip } from "../desktop/main/tray.ts";
import { bootstrapScript } from "../desktop/main/webviewProtocol.ts";
import { createWebviews } from "../desktop/shim/webviews.ts";
import { TabInputWebview } from "../desktop/shim/types.ts";
import type { Runtime } from "../desktop/shim/runtime.ts";

function fakeRuntime() {
  const calls: Array<{ method: string; params: any; ui?: boolean }> = [];
  const handlers = new Map<string, Array<(params: any) => void>>();
  const runtime: Runtime = {
    call: async (method, params, options) => (calls.push({ method, params, ui: options?.ui }), undefined as any),
    notify: (method, params, options) => void calls.push({ method, params, ui: options?.ui }),
    on(name, handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      return { dispose: () => handlers.set(name, (handlers.get(name) ?? []).filter((h) => h !== handler)) };
    },
    log: () => {}
  };
  return { runtime, calls, push: (name: string, params: unknown) => (handlers.get(name) ?? []).forEach((h) => h(params)) };
}

const saved = {
  version: 1 as const,
  active: 0,
  tabs: [
    { viewType: "argusControlCenter", title: "Argus", index: 0 },
    { viewType: "argusChat", title: "Chat one", state: { sessionIds: ["a"] }, index: 1 },
    { viewType: "argusChat", title: "Chat two", state: { sessionIds: ["b"] }, index: 2 }
  ]
};

function setup(layout = saved) {
  const host = fakeRuntime();
  const webviews = createWebviews(host.runtime, { defaultRoots: () => [] });
  webviews.loadLayout(layout);
  const restored: Array<{ viewType: string; state: unknown; panel: any }> = [];
  const serializer = (viewType: string) => ({
    deserializeWebviewPanel(panel: any, state: unknown) {
      restored.push({ viewType, state, panel });
    }
  });
  const tabs = () => webviews.tabGroups.all[0].tabs as any[];
  const show = (index: number) => host.push("webview.viewState", { id: ids()[index], active: true, visible: true });
  const ids = () => host.calls.filter((call) => call.method === "webview.create" && call.params.replay).map((call) => call.params.id).filter((id, i, all) => all.indexOf(id) === i);
  webviews.replay();
  return { host, webviews, restored, serializer, tabs, show, ids };
}

describe("parseLayout", () => {
  it("keeps valid tabs in order, drops bad ones and follows the active tab", () => {
    const layout = parseLayout({ active: 2, tabs: [{ viewType: "a", title: "A" }, { viewType: 5, title: "x" }, null, { viewType: "b", title: "B", state: { x: 1 } }] });
    assert.deepEqual(layout.tabs.map((tab) => [tab.viewType, tab.index]), [["a", 0], ["b", 1]]);
    assert.equal(layout.active, -1);
    assert.equal(parseLayout({ active: 3, tabs: [{ viewType: "a", title: "A" }, 1, 2, { viewType: "b", title: "B" }] }).active, 1);
    assert.deepEqual(parseLayout("junk"), { version: 1, active: -1, tabs: [] });
  });
});

describe("LayoutStore", () => {
  it("saves and loads, and ignores saves after the final one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "argus-layout-"));
    try {
      const store = new LayoutStore(dir, "abc");
      assert.deepEqual(store.load().tabs, []);
      assert.equal(store.save(saved), true);
      assert.equal(new LayoutStore(dir, "abc").load().tabs.length, 3);
      assert.equal(store.save(saved, { final: true }), true);
      assert.equal(store.save({ version: 1, active: -1, tabs: [] }), false, "a save after the final one must be refused");
      assert.equal(store.load().tabs.length, 3);
      fs.writeFileSync(path.join(dir, "bad.json"), "{nope");
      assert.deepEqual(new LayoutStore(dir, "bad").load().tabs, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("saved tabs and lazy restore", () => {
  it("lists saved tabs as stable TabInputWebview tabs without restoring any", () => {
    const { webviews, restored, serializer, tabs } = setup();
    webviews.registerWebviewPanelSerializer("argusChat", serializer("argusChat"));
    const first = tabs();
    assert.equal(first.length, 3);
    assert.ok(first.every((tab) => tab.input instanceof TabInputWebview));
    assert.deepEqual(first.map((tab) => tab.label), ["Argus", "Chat one", "Chat two"]);
    assert.equal(webviews.tabGroups.all[0].activeTab, first[0]);
    assert.equal(first[0].isActive, true);
    assert.deepEqual(tabs(), first);
    assert.ok(tabs().every((tab, i) => tab === first[i]), "tabGroups.all must return the same Tab objects");
    assert.equal(restored.length, 0);
  });

  it("restores only the tab that is shown, with its saved state, in the same Tab object", () => {
    const { host, webviews, restored, serializer, tabs, show } = setup();
    webviews.registerWebviewPanelSerializer("argusChat", serializer("argusChat"));
    const before = tabs();
    const events: string[] = [];
    webviews.tabGroups.onDidChangeTabs(() => events.push("changed"));
    show(2);
    return Promise.resolve().then(() => {
      assert.equal(restored.length, 1);
      assert.equal(restored[0].viewType, "argusChat");
      assert.deepEqual(restored[0].state, { sessionIds: ["b"] });
      assert.equal(restored[0].panel.title, "Chat two");
      assert.ok(tabs().every((tab, i) => tab === before[i]), "a restored tab keeps its Tab object");
      assert.equal(webviews.tabGroups.all[0].activeTab, before[2]);
      assert.ok(events.length >= 1);
      const create = host.calls.filter((call) => call.method === "webview.create" && call.params.restored);
      assert.equal(create.length, 1);
      assert.equal(create[0].params.state && (create[0].params.state as any).sessionIds[0], "b");
      show(2);
      show(1);
      return Promise.resolve();
    }).then(() => {
      assert.equal(restored.length, 2, "showing the same tab twice must not restore it twice");
      assert.deepEqual(restored.map((entry) => (entry.state as any).sessionIds[0]), ["b", "a"]);
    });
  });

  it("waits for a serializer that registers late", async () => {
    const { webviews, restored, serializer, show } = setup();
    show(1);
    await Promise.resolve();
    assert.equal(restored.length, 0);
    webviews.registerWebviewPanelSerializer("argusChat", serializer("argusChat"));
    await Promise.resolve();
    assert.equal(restored.length, 1);
    assert.deepEqual((restored[0].state as any).sessionIds, ["a"]);
  });

  it("a restored panel closes like any other: the tab goes and onDidDispose fires", async () => {
    const { webviews, restored, serializer, tabs, show } = setup();
    webviews.registerWebviewPanelSerializer("argusChat", serializer("argusChat"));
    show(1);
    await Promise.resolve();
    let disposed = 0;
    restored[0].panel.onDidDispose(() => disposed++);
    const closed: unknown[] = [];
    webviews.tabGroups.onDidChangeTabs((event: any) => closed.push(...event.closed));
    restored[0].panel.dispose();
    assert.equal(disposed, 1);
    assert.equal(tabs().length, 2);
    assert.equal(closed.length, 1);
  });

  it("closing a tab that was never restored removes it without calling the serializer", () => {
    const { host, webviews, restored, serializer, tabs, ids } = setup();
    webviews.registerWebviewPanelSerializer("argusChat", serializer("argusChat"));
    host.push("webview.closed", { id: ids()[1] });
    assert.equal(tabs().length, 2);
    assert.equal(restored.length, 0);
  });

  it("closes saved tabs nobody can restore once the serializers have had time to register", () => {
    const { host, webviews, restored, serializer, tabs } = setup();
    webviews.registerWebviewPanelSerializer("argusChat", serializer("argusChat"));
    webviews.pruneUnrestorable();
    assert.deepEqual(tabs().map((tab) => tab.label), ["Chat one", "Chat two"], "the Control Center tab has no serializer here");
    assert.ok(host.calls.some((call) => call.method === "webview.dispose"));
    assert.equal(restored.length, 0);
  });

  it("snapshots tabs in order with the latest setState value, and saves for good before disposal", async () => {
    const { host, webviews, restored, serializer, show, ids } = setup();
    webviews.registerWebviewPanelSerializer("argusChat", serializer("argusChat"));
    show(1);
    await Promise.resolve();
    host.push("webview.state", { id: ids()[1], state: { sessionIds: ["a"], scroll: 42 } });
    restored[0].panel.title = "Renamed";
    const snapshot = webviews.layoutSnapshot();
    assert.deepEqual(snapshot.tabs.map((tab) => tab.title), ["Argus", "Renamed", "Chat two"]);
    assert.deepEqual(snapshot.tabs[1].state, { sessionIds: ["a"], scroll: 42 });
    assert.deepEqual(snapshot.tabs[2].state, { sessionIds: ["b"] });
    assert.equal(snapshot.active, 1);
    await webviews.saveLayout();
    const final = host.calls.filter((call) => call.method === "layout.save");
    assert.equal(final.length, 1);
    assert.equal(final[0].params.final, true);
    assert.equal(final[0].params.layout.tabs.length, 3);
    // Disposing the panels afterwards (ChatManager.dispose) must not produce another save.
    restored[0].panel.dispose();
    host.push("webview.state", { id: ids()[2], state: {} });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(host.calls.filter((call) => call.method === "layout.save").length, 1);
    webviews.dispose();
  });
});

describe("replay for a reloaded window page", () => {
  it("sends every tab again in order, with the active one flagged, and keeps queued messages", async () => {
    const { host, webviews, serializer, show, ids } = setup();
    webviews.registerWebviewPanelSerializer("argusChat", serializer("argusChat"));
    show(1);
    await Promise.resolve();
    const panel = webviews.createWebviewPanel("other", "Other", 1, { enableScripts: true });
    panel.webview.html = "<html></html>";
    await panel.webview.postMessage({ hello: 1 });
    host.calls.length = 0;
    webviews.replay();
    const creates = host.calls.filter((call) => call.method === "webview.create");
    assert.deepEqual(creates.map((call) => call.params.title), ["Argus", "Chat one", "Chat two", "Other"]);
    assert.ok(creates.every((call) => call.params.replay === true && call.ui === true));
    assert.equal(creates.filter((call) => call.params.active).length, 1);
    assert.equal(creates[3].params.active, true);
    assert.equal(creates[0].params.placeholder, true);
    assert.equal(creates[1].params.placeholder, undefined);
    assert.ok(host.calls.some((call) => call.method === "webview.html" && call.params.html === "<html></html>"));
    // The message waits for the reloaded page, not lost.
    host.push("webview.loaded", { id: creates[3].params.id, seq: 1 });
    assert.ok(host.calls.some((call) => call.method === "webview.postMessage" && call.params.message.hello === 1));
    assert.ok(ids().length >= 3);
  });
});

describe("desktop-only settings and the tray", () => {
  const desktop = { contributes: { configuration: { title: "D", properties: { "argus.desktop.closeToTray": { type: "boolean", default: true, defaultByPlatform: { darwin: false } } } } } };
  it("merges desktop settings into the configuration with the platform default", () => {
    const base = { contributes: { configuration: { title: "Argus", properties: { "argus.a": { default: 1 } } } } };
    const mac = mergeDesktopPackage(base, desktop, "darwin") as any;
    assert.equal(mac.contributes.configuration.length, 2);
    assert.equal(mac.contributes.configuration[1].properties["argus.desktop.closeToTray"].default, false);
    assert.equal("defaultByPlatform" in mac.contributes.configuration[1].properties["argus.desktop.closeToTray"], false);
    const win = mergeDesktopPackage(base, desktop, "win32") as any;
    assert.equal(win.contributes.configuration[1].properties["argus.desktop.closeToTray"].default, true);
    assert.equal(base.contributes.configuration.properties["argus.a"].default, 1);
    assert.equal(mergeDesktopPackage(base, undefined, "win32"), base);
    assert.deepEqual(desktopDefaults(desktop, "linux"), { "argus.desktop.closeToTray": true });
    assert.deepEqual(desktopDefaults(desktop, "darwin"), { "argus.desktop.closeToTray": false });
  });

  it("reads the need-you count from the status bar item and builds the tray menu", () => {
    assert.equal(attentionCount([{ text: "$(bell-dot) 3 need you · oldest 5m", visible: true }]), 3);
    assert.equal(attentionCount([{ text: "$(bell-dot) 3 need you · oldest 5m", visible: false }]), 0);
    assert.equal(attentionCount([{ text: "$(sync~spin) Usage", visible: true }, { text: "$(bell-dot) 12 need you", visible: true }]), 12);
    assert.equal(attentionCount([]), 0);
    assert.equal(trayTooltip(2), "Argus Desktop - 2 need you");
    assert.equal(trayTooltip(0), "Argus Desktop");
    assert.deepEqual(trayMenu(4).map((item) => item.label ?? item.type), ["Show Argus", "4 need you", "separator", "Quit"]);
    assert.equal(trayMenu(4)[1].enabled, false);
  });
});

describe("webview start-up script", () => {
  it("starts from the saved state, and sends right-clicks with the merged context", () => {
    const script = bootstrapScript({ id: "panel-1", seq: 1, theme: defaultTheme("dark"), state: { sessionIds: ["a"] } });
    assert.ok(script.includes('"sessionIds":["a"]'));
    assert.ok(script.includes("data-vscode-context"));
    assert.ok(script.includes('send("contextmenu"'));
    // The script must still be valid JavaScript.
    new Function(script);
  });
});
