import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { Bridge, transportPair } from "../desktop/exthost/bridge.ts";
import { createCommands } from "../desktop/shim/commands.ts";
import { createConfiguration, defaultsFrom } from "../desktop/shim/config.ts";
import { createShim } from "../desktop/shim/index.ts";
import { createLogOnce, namespaceProxy } from "../desktop/shim/missing.ts";
import { createMemento } from "../desktop/shim/storage.ts";
import { Disposable, EventEmitter, Range, setListenerErrorReporter, Uri } from "../desktop/shim/types.ts";
import { nullRuntime } from "../desktop/shim/runtime.ts";
import type { Runtime, ShimInit } from "../desktop/shim/runtime.ts";
import { fileForWebviewPath, isInsideRoots, toWebviewUri } from "../desktop/shim/webviewUri.ts";
import { declaredApi } from "../scripts/check-desktop-api.mjs";
import implemented from "../desktop/shim/implemented.json" with { type: "json" };
import declared from "../desktop/shim/vscodeApi.json" with { type: "json" };

// A runtime that records what the shim sends and lets a test push events in.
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

const packageJSON = {
  name: "argus-control-center",
  publisher: "importstar",
  version: "1.0.0",
  contributes: { configuration: [{ properties: { "argus.a": { default: 1 }, "argus.nested.b": { default: "x" }, "argus.list": { default: [1] } } }, { properties: { "argus.other": { default: false } } }] }
};

function init(overrides: Partial<ShimInit> = {}): ShimInit {
  return { extensionRoot: path.resolve("."), packageJSON, userDataDir: "u", unpackaged: true, folders: [], settings: { user: {}, workspace: {} }, globalState: {}, workspaceState: {}, focused: true, themeKind: 2, ...overrides };
}

describe("EventEmitter and Disposable", () => {
  it("delivers to listeners, stops after dispose, and survives a throwing listener", () => {
    const reported: unknown[] = [];
    setListenerErrorReporter((error) => reported.push(error));
    const emitter = new EventEmitter<number>();
    const seen: number[] = [];
    const first = emitter.event((n) => seen.push(n));
    emitter.event(() => {
      throw new Error("boom");
    });
    emitter.event((n) => seen.push(n * 10));
    emitter.fire(1);
    first.dispose();
    emitter.fire(2);
    assert.deepEqual(seen, [1, 10, 20]);
    emitter.dispose();
    emitter.fire(3);
    assert.deepEqual(seen, [1, 10, 20]);
    assert.equal(reported.length, 2);
  });

  it("adds a subscription to the disposables list and Disposable.from disposes each once", () => {
    const emitter = new EventEmitter<void>();
    const list: Disposable[] = [];
    emitter.event(() => {}, undefined, list);
    assert.equal(list.length, 1);
    let count = 0;
    const all = Disposable.from({ dispose: () => count++ }, { dispose: () => count++ });
    all.dispose();
    all.dispose();
    assert.equal(count, 2);
  });
});

describe("Uri and ranges", () => {
  it("round-trips file paths and joins segments", () => {
    const base = Uri.file(path.resolve("/tmp/x"));
    assert.equal(Uri.joinPath(base, "a", "b.txt").fsPath, path.join(base.fsPath, "a", "b.txt"));
    assert.equal(Uri.parse("argus://new-agent?prompt=hi").query, "prompt=hi");
    assert.ok(Uri.file("/a") instanceof Uri);
  });

  it("orders range ends", () => {
    const range = new Range(5, 1, 2, 3);
    assert.equal(range.start.line, 2);
    assert.equal(range.end.line, 5);
  });
});

describe("command registry", () => {
  it("runs registered commands, rejects duplicates, forwards unknown ones to the host", async () => {
    const { runtime, calls } = fakeRuntime();
    const commands = createCommands(runtime);
    const registration = commands.registerCommand("a.b", (x: number) => x + 1);
    assert.equal(await commands.executeCommand("a.b", 1), 2);
    assert.throws(() => commands.registerCommand("a.b", () => {}), /already exists/);
    await commands.executeCommand("workbench.action.openSettings", "argus");
    assert.deepEqual(calls.find((c) => c.method === "command.execute")?.params, { command: "workbench.action.openSettings", args: ["argus"] });
    registration.dispose();
    assert.deepEqual(await commands.getCommands(), []);
  });
});

describe("configuration", () => {
  const make = (user = {}, workspace = {}, folder = true) => {
    const { runtime, calls } = fakeRuntime();
    const config = createConfiguration(runtime, defaultsFrom(packageJSON), { user, workspace }, () => folder);
    return { config, calls };
  };

  it("reads defaults, then user, then workspace", () => {
    const { config } = make({ "argus.a": 2 }, { "argus.a": 3, "argus.other": true });
    const argus = config.getConfiguration("argus");
    assert.equal(argus.get("a"), 3);
    assert.equal(argus.get("other"), true);
    assert.equal(argus.get("missing", "fallback"), "fallback");
    assert.equal(config.getConfiguration().get("argus.nested.b"), "x");
  });

  it("builds an object from keys below a section and exposes inspect", () => {
    const { config } = make({ "argus.nested.c": 1 });
    assert.deepEqual(config.getConfiguration("argus").get("nested"), { b: "x", c: 1 });
    const inspected = config.getConfiguration("argus").inspect<number>("a");
    assert.deepEqual([inspected?.defaultValue, inspected?.globalValue, inspected?.workspaceValue], [1, undefined, undefined]);
  });

  it("update changes the local copy before it resolves, fires one change event and tells the host", async () => {
    const { config, calls } = make();
    const events: string[][] = [];
    config.onDidChangeConfiguration((e) => events.push(["argus.a", "argus.other", "argus.nested"].filter((s) => e.affectsConfiguration(s))));
    const argus = config.getConfiguration("argus");
    const pending = argus.update("a", 7, 1);
    assert.equal(config.getConfiguration("argus").get("a"), 7, "visible before the promise resolves");
    await pending;
    assert.deepEqual(events, [["argus.a"]]);
    assert.deepEqual(calls.find((c) => c.method === "settings.update")?.params, { scope: "user", key: "argus.a", value: 7 });
    await argus.update("a", 7, 1);
    assert.equal(events.length, 1, "writing the same value is not a change");
    await argus.update("a", undefined, 2);
    assert.equal(calls.at(-1)?.params.scope, "workspace");
  });

  it("puts the old value back and says so when main could not save the change", async () => {
    const { runtime } = fakeRuntime();
    runtime.call = async () => {
      throw new Error("settings.json has comments");
    };
    const config = createConfiguration(runtime, defaultsFrom(packageJSON), { user: {}, workspace: {} }, () => true);
    const events: boolean[] = [];
    config.onDidChangeConfiguration((e) => events.push(e.affectsConfiguration("argus.a")));
    const argus = config.getConfiguration("argus");
    const before = argus.get("a");
    await assert.rejects(argus.update("a", 7, 1), /has comments/);
    assert.equal(config.getConfiguration("argus").get("a"), before);
    assert.deepEqual(events, [true, true], "once for the change and once for the rollback");
  });

  it("an update with no target goes to the workspace only when a folder is open", async () => {
    const withFolder = make();
    await withFolder.config.getConfiguration("argus").update("a", 5);
    assert.equal(withFolder.calls.at(-1)?.params.scope, "workspace");
    const without = make({}, {}, false);
    await without.config.getConfiguration("argus").update("a", 5);
    assert.equal(without.calls.at(-1)?.params.scope, "user");
  });

  it("applies settings pushed from the host and reports what changed", () => {
    const { config } = make({ "argus.a": 2 });
    const events: boolean[] = [];
    config.onDidChangeConfiguration((e) => events.push(e.affectsConfiguration("argus.a"), e.affectsConfiguration("argus.other"), e.affectsConfiguration("argus")));
    config.applyRemote({ user: { "argus.a": 5 }, workspace: {} });
    assert.deepEqual(events, [true, false, true]);
    assert.equal(config.getConfiguration("argus").get("a"), 5);
  });
});

describe("state", () => {
  it("keeps updates local first and tells the host", async () => {
    const { runtime, calls } = fakeRuntime();
    const { memento, applyRemote } = createMemento(runtime, "global", { a: 1 });
    const pending = memento.update("b", { x: 1 });
    assert.deepEqual(memento.get("b"), { x: 1 });
    await pending;
    await memento.update("a", undefined);
    assert.deepEqual(memento.keys(), ["b"]);
    assert.equal(memento.get("a", "dflt"), "dflt");
    assert.deepEqual(calls.map((c) => [c.method, c.params.key]), [["state.update", "b"], ["state.update", "a"]]);
    applyRemote("c", 3);
    assert.equal(memento.get("c"), 3);
  });
});

describe("namespace proxies", () => {
  const api = { functions: ["doIt"], events: ["onDidThing"], variables: ["thing"] };
  const logs: string[] = [];
  const make = () => namespaceProxy("ns", { present: 1 } as Record<string, any>, api, createLogOnce((m) => logs.push(m)));

  it("throws a clear error for a missing function and logs it once", () => {
    const ns = make();
    assert.throws(() => ns.doIt(), /vscode\.ns\.doIt is not available in Argus Desktop/);
    assert.throws(() => ns.undeclared(), /vscode\.ns\.undeclared is not available in Argus Desktop/);
    assert.throws(() => ns.doIt());
    assert.equal(logs.filter((l) => l.includes("ns.doIt")).length, 1);
  });

  it("gives a missing onDid* event that never fires, and reads missing variables as undefined", () => {
    const ns = make();
    let fired = 0;
    const subscription = ns.onDidThing(() => fired++);
    assert.equal(typeof subscription.dispose, "function");
    assert.equal(typeof ns.onDidUndeclaredThing(() => {}).dispose, "function");
    assert.equal(ns.thing, undefined);
    assert.equal(fired, 0);
  });

  it("is not mistaken for a promise or an ES module, and lists declared keys", () => {
    const ns = make();
    assert.equal(ns.then, undefined);
    assert.equal(ns.__esModule, undefined);
    assert.equal(ns.present, 1);
    assert.deepEqual(Object.keys(ns).sort(), ["doIt", "onDidThing", "present", "thing"]);
    assert.equal({ ...ns }.present, 1);
  });
});

describe("shim object", () => {
  it("has every top-level key @types/vscode declares", () => {
    const { vscode } = createShim(nullRuntime, init());
    for (const name of [...Object.keys(declared.namespaces), ...declared.classes, ...Object.keys(declared.enums), ...declared.variables]) {
      assert.ok(name in vscode, `vscode.${name}`);
    }
    assert.equal(vscode.version, "1.90.0");
  });

  it("declares the same API as the installed @types/vscode", () => {
    assert.deepEqual(declaredApi(), declared, "run node scripts/check-desktop-api.mjs --write-api");
  });

  it("throws on constructing a class it lacks and has real enum values", () => {
    const { vscode } = createShim(nullRuntime, init()) as { vscode: Record<string, any> };
    assert.throws(() => new vscode.CodeLens(), /vscode\.CodeLens is not available in Argus Desktop/);
    assert.equal(vscode.ViewColumn.One, 1);
    assert.equal(vscode.ConfigurationTarget[1], "Global");
    assert.equal(vscode.ExtensionMode.Production, 1);
    assert.equal(vscode.env.appName, "Argus Desktop");
  });

  it("really implements everything implemented.json lists for namespaces and classes", () => {
    const { vscode } = createShim(nullRuntime, init()) as { vscode: Record<string, any> };
    for (const name of implemented.implemented) {
      const parts = name.split(".");
      const [head, member] = parts;
      if (head in declared.namespaces && member) {
        const value = vscode[head][member];
        const dummy = value === undefined && (declared.namespaces as Record<string, { variables: string[] }>)[head].variables.includes(member);
        assert.ok(dummy || (typeof value !== "function" || value.name !== "missing"), `${name} is implemented`);
        assert.ok(value !== undefined || dummy, `${name} exists`);
      } else if (parts.length === 1 && declared.classes.includes(head)) {
        assert.doesNotThrow(() => (vscode[head] as { prototype: unknown }).prototype, head);
        assert.ok(!(String(vscode[head]).includes("is not available")), `${head} is implemented`);
      }
    }
  });

  it("fires window state before listeners can read a stale value", () => {
    const { runtime, push } = fakeRuntime();
    const { vscode } = createShim(runtime, init()) as { vscode: Record<string, any> };
    const seen: boolean[] = [];
    vscode.window.onDidChangeWindowState((state: { focused: boolean }) => seen.push(vscode.window.state.focused === state.focused));
    push("window.focus", { focused: false });
    assert.deepEqual(seen, [true]);
    assert.equal(vscode.window.state.focused, false);
  });

  it("returns the caller's own message item and rewrites argus:// links", async () => {
    const { runtime, calls, push } = fakeRuntime();
    const ask = runtime.call;
    runtime.call = async (method, params, options) => (method === "ui.showMessage" ? 1 : ask(method, params, options)) as any;
    const { vscode } = createShim(runtime, init()) as { vscode: Record<string, any> };
    const item = { title: "Two" };
    assert.equal(await vscode.window.showInformationMessage("Pick", { modal: true }, "One", item), item);
    assert.equal(await vscode.window.showWarningMessage("Pick", "One", "Two"), "Two");
    let handled = "";
    vscode.window.registerUriHandler({ handleUri: (uri: { path: string; query: string }) => (handled = `${uri.path}?${uri.query}`) });
    push("uri.open", { uri: "argus://new-agent?prompt=hi" });
    assert.equal(handled, "/new-agent?prompt=hi");
    assert.equal(calls.length, 0);
  });

  it("keeps a panel's messages until its page loaded and reloads wait again", async () => {
    const { runtime, calls, push } = fakeRuntime();
    const { vscode } = createShim(runtime, init({ folders: [path.resolve("/tmp/work")] })) as { vscode: Record<string, any> };
    const panel = vscode.window.createWebviewPanel("t", "Title", vscode.ViewColumn.One, { enableScripts: true });
    const id = calls.find((c) => c.method === "webview.create")!.params.id as string;
    assert.ok(calls.every((c) => c.ui || !c.method.startsWith("webview.")), "webview calls are window calls");
    assert.equal(panel.webview.cspSource, `argus-webview://${id}`);
    assert.equal(panel.webview.asWebviewUri(Uri.file(path.resolve("/tmp/a b.js"))).authority, id);
    panel.webview.html = "<html></html>";
    await panel.webview.postMessage({ n: 1 });
    const posts = () => calls.filter((c) => c.method === "webview.postMessage").map((c) => c.params.message.n);
    assert.deepEqual(posts(), []);
    push("webview.loaded", { id, seq: 99 });
    assert.deepEqual(posts(), [], "a load of an older page does not count");
    push("webview.loaded", { id, seq: 1 });
    assert.deepEqual(posts(), [1]);
    panel.webview.html = "<html>2</html>";
    await panel.webview.postMessage({ n: 2 });
    assert.deepEqual(posts(), [1]);
    push("webview.loaded", { id, seq: 2 });
    assert.deepEqual(posts(), [1, 2]);

    const received: unknown[] = [];
    panel.webview.onDidReceiveMessage((m: unknown) => received.push(m));
    push("webview.message", { id, message: "hi" });
    assert.deepEqual(received, ["hi"]);

    const states: boolean[] = [];
    panel.onDidChangeViewState((e: { webviewPanel: { visible: boolean } }) => states.push(e.webviewPanel.visible));
    push("webview.viewState", { id, active: false, visible: false });
    assert.equal(panel.visible, false);
    assert.deepEqual(states, [false]);

    assert.equal(vscode.window.tabGroups.all[0].tabs.length, 1);
    assert.ok(vscode.window.tabGroups.all[0].tabs[0].input instanceof vscode.TabInputWebview);
    let disposed = 0;
    panel.onDidDispose(() => disposed++);
    push("webview.closed", { id });
    push("webview.closed", { id });
    assert.equal(disposed, 1);
    assert.equal(vscode.window.tabGroups.all[0].tabs.length, 0);
    assert.equal(await panel.webview.postMessage({}), false);
  });

  it("never throws from its placeholders", async () => {
    const { vscode } = createShim(fakeRuntime().runtime, init()) as { vscode: Record<string, any> };
    assert.equal(await vscode.window.showQuickPick(["a"]), undefined);
    assert.equal(await vscode.window.showInputBox(), undefined);
    const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1);
    bar.text = "x";
    bar.show();
    bar.dispose();
    const view = vscode.window.createTreeView("v", { treeDataProvider: {} });
    view.badge = { value: 1, tooltip: "" };
    view.dispose();
    const pick = vscode.window.createQuickPick();
    const hidden = new Promise((resolve) => pick.onDidHide(resolve));
    pick.show();
    await hidden;
    vscode.window.createTerminal({ name: "t" }).show();
    assert.deepEqual(await vscode.workspace.findFiles("**"), []);
    assert.equal(await vscode.window.withProgress({ location: 15 }, async () => 5), 5);
  });
});

describe("bridge", () => {
  it("answers requests both ways, holds window calls until ready, and drops pending calls on close", async () => {
    const [a, b] = transportPair();
    const left = new Bridge(a);
    const right = new Bridge(b);
    right.handle("double", (n: number) => n * 2);
    right.handle("fail", () => {
      throw new Error("nope");
    });
    assert.equal(await left.call("double", 4), 8);
    await assert.rejects(left.call("fail"), /nope/);
    await assert.rejects(left.call("unknown"), /no handler/);

    const seen: string[] = [];
    right.on("hello", (name) => seen.push(name));
    left.notify("hello", "early", { ui: true });
    left.notify("hello", "direct");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(seen, ["direct"]);
    left.setShellReady();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(seen, ["direct", "early"]);

    right.handle("never", () => new Promise(() => {}));
    let settled = false;
    const markSettled = () => (settled = true);
    left.call("never").then(markSettled, markSettled);
    left.close();
    left.call("late").then(markSettled, markSettled);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(settled, false, "calls pending at close, or made after it, never settle (as in VS Code)");
    right.close();
  });
});

describe("webview resources", () => {
  it("maps a file to a panel URL and back", () => {
    const file = path.resolve("/tmp/media/a b.js");
    const url = toWebviewUri("panel-1", Uri.file(file));
    assert.equal(url.scheme, "argus-webview");
    assert.equal(url.authority, "panel-1");
    assert.equal(fileForWebviewPath(url.path.split("/").map(encodeURIComponent).join("/")), Uri.file(file).fsPath);
    assert.equal(fileForWebviewPath("/index.html"), undefined);
    assert.equal(fileForWebviewPath("/file/%E0%A4%A"), undefined);
  });

  it("only allows files inside the roots", () => {
    assert.ok(isInsideRoots("/a/b/c.js", ["/a/b"], "linux"));
    assert.ok(isInsideRoots("/a/b", ["/a/b"], "linux"));
    assert.ok(!isInsideRoots("/a/bc/c.js", ["/a/b"], "linux"));
    assert.ok(!isInsideRoots("/a/b/../x.js", ["/a/b"], "linux"));
    assert.ok(!isInsideRoots("/a/B/c.js", ["/a/b"], "linux"));
    assert.ok(isInsideRoots("C:\\Users\\X\\media\\a.js", ["c:\\users\\x\\media"], "win32"));
    assert.ok(!isInsideRoots("C:\\Users\\X\\media\\..\\.ssh\\id", ["C:\\Users\\X\\media"], "win32"));
    assert.ok(!isInsideRoots("D:\\Users\\X\\media\\a.js", ["C:\\Users\\X\\media"], "win32"));
    assert.ok(!isInsideRoots("/a/b/c.js", [], "linux"));
  });
});
