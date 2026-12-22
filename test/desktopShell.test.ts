// Parts of the desktop window UI that need no Electron: when clauses, menus, shortcuts, quick pick/input box,
// status bar order, tree handles, progress.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parseCodicons, stripCodicons } from "../desktop/shared/codicon.ts";
import { chordMatches, parseChord, resolveKeybindings } from "../desktop/shared/keybinding.ts";
import { menuEntries, paletteEntries, splitMenu } from "../desktop/shared/menus.ts";
import type { Contributes } from "../desktop/shared/menus.ts";
import { filterHandles } from "../desktop/shared/quickFilter.ts";
import { orderStatusItems } from "../desktop/shared/statusBarOrder.ts";
import { evaluateWhen, lookupFrom, parseWhen, whenError } from "../desktop/shared/whenClause.ts";
import { notificationFor, shouldNotify } from "../desktop/main/notifications.ts";
import { GenerationHandles, HandleTable } from "../desktop/shim/handles.ts";
import { createProgress } from "../desktop/shim/progress.ts";
import { createQuickInput } from "../desktop/shim/quickInput.ts";
import type { Runtime } from "../desktop/shim/runtime.ts";
import { createStatusBar } from "../desktop/shim/statusBar.ts";
import { createTrees } from "../desktop/shim/tree.ts";
import { EventEmitter, ThemeColor, ThemeIcon } from "../desktop/shim/types.ts";
import { TreeModel } from "../desktop/shell/treeModel.ts";

const root = path.resolve(import.meta.dirname, "..");
const contributes = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).contributes as Contributes;

function fakeRuntime() {
  const sent: Array<{ method: string; params: any }> = [];
  const handlers = new Map<string, Set<(params: any) => void>>();
  const runtime: Runtime = {
    call: () => Promise.reject(new Error("no host")),
    notify: (method, params) => void sent.push({ method, params }),
    on(name, handler) {
      const set = handlers.get(name) ?? new Set();
      set.add(handler);
      handlers.set(name, set);
      return { dispose: () => void set.delete(handler) };
    },
    log: () => {}
  };
  return {
    runtime,
    sent,
    emit: (name: string, params: unknown) => handlers.get(name)?.forEach((handler) => handler(params)),
    last: (method: string) => [...sent].reverse().find((entry) => entry.method === method)?.params
  };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("when clauses", () => {
  const every = (): string[] => {
    const whens = new Set<string>();
    for (const items of Object.values(contributes.menus ?? {})) {
      for (const item of items) {
        if (item.when) whens.add(item.when);
      }
    }
    for (const item of contributes.viewsWelcome ?? []) if (item.when) whens.add(item.when);
    for (const item of contributes.keybindings ?? []) if (item.when) whens.add(item.when);
    for (const views of Object.values(contributes.views ?? {})) for (const view of views) if (view.when) whens.add(view.when);
    return [...whens];
  };

  it("parses every when clause in package.json", () => {
    const list = every();
    assert.ok(list.length >= 5, "package.json has when clauses to test");
    for (const when of list) {
      assert.equal(whenError(when), undefined, `${when}: ${whenError(when)}`);
    }
  });

  it("gives the expected answer for the package.json clauses", () => {
    const view = (viewItem?: string) => lookupFrom({ view: "argusSessions", viewItem });
    assert.equal(evaluateWhen("view == argusSessions", view()), true);
    assert.equal(evaluateWhen("view == argusSessions", lookupFrom({ view: "other" })), false);
    assert.equal(evaluateWhen("view == argusSessions && viewItem =~ /session/", view("session active")), true);
    assert.equal(evaluateWhen("view == argusSessions && viewItem =~ /session/", view("group")), false);
    assert.equal(evaluateWhen("view == argusSessions && viewItem =~ /session/", view(undefined)), false);
    assert.equal(evaluateWhen("view == argusSessions && viewItem =~ /session/ && viewItem =~ /active/", view("session archived")), false);
    assert.equal(evaluateWhen("view == argusSessions && viewItem =~ /session/ && viewItem =~ /active/", view("session active unread")), true);
    assert.equal(evaluateWhen("view == argusSessions && viewItem == worktree", view("worktree")), true);
    assert.equal(evaluateWhen("view == argusSessions && viewItem == worktree", view("session")), false);
    assert.equal(evaluateWhen("webviewSection == 'argusLink'", lookupFrom({ webviewSection: "argusLink" })), true);
    assert.equal(evaluateWhen("webviewSection == 'argusLink'", lookupFrom({})), false);
    assert.equal(evaluateWhen("false", view()), false);
    assert.equal(evaluateWhen(undefined, view()), true);
  });

  it("reads config.* from the settings, and handles negation, or, parentheses and flags", () => {
    const lookup = lookupFrom({ a: true }, { "argus.usage.enabled": true, "argus.x": "yes" });
    assert.equal(evaluateWhen("config.argus.usage.enabled", lookup), true);
    assert.equal(evaluateWhen("!config.argus.usage.enabled", lookup), false);
    assert.equal(evaluateWhen("config.argus.x == yes", lookup), true);
    assert.equal(evaluateWhen("config.argus.x != yes", lookup), false);
    assert.equal(evaluateWhen("!a || b", lookup), false);
    assert.equal(evaluateWhen("(a || b) && !c", lookup), true);
    assert.equal(evaluateWhen("config.argus.x =~ /^YE/i", lookup), true);
    assert.equal(evaluateWhen("a === true", lookup), true);
  });

  it("treats a clause it cannot parse as false and says why", () => {
    for (const bad of ["a &&", "a ==", "(a", "a =~ b", "a =~ /(/", "&& a"]) {
      assert.ok(whenError(bad), bad);
      assert.equal(evaluateWhen(bad, lookupFrom({ a: true })), false, bad);
    }
    assert.throws(() => parseWhen("a b"));
  });
});

describe("menus and the palette", () => {
  it("shows the title buttons of the sessions view, navigation group first", () => {
    const entries = menuEntries(contributes, "view/title", lookupFrom({ view: "argusSessions" }));
    const { inline, groups } = splitMenu(entries, "navigation");
    assert.deepEqual(inline.map((entry) => entry.command), ["argus.sessions.newChat", "argus.sessions.refresh"]);
    assert.deepEqual(inline.map((entry) => entry.icon), ["add", "refresh"]);
    assert.equal(groups.flat().length, 3);
    assert.deepEqual(menuEntries(contributes, "view/title", lookupFrom({ view: "other" })), []);
  });

  it("orders the inline buttons of a session row by their @n and respects viewItem", () => {
    const lookup = (viewItem: string) => lookupFrom({ view: "argusSessions", viewItem });
    const active = splitMenu(menuEntries(contributes, "view/item/context", lookup("session active unread")), "inline").inline;
    assert.deepEqual(active.map((entry) => entry.command), ["argus.sessions.rename", "argus.sessions.open", "argus.sessions.markRead", "argus.sessions.archive"]);
    const archived = splitMenu(menuEntries(contributes, "view/item/context", lookup("session archived")), "inline").inline;
    assert.deepEqual(archived.map((entry) => entry.command), ["argus.sessions.rename", "argus.sessions.open", "argus.sessions.unarchive"]);
    assert.deepEqual(menuEntries(contributes, "view/item/context", lookup("group")), []);
    assert.deepEqual(menuEntries(contributes, "view/item/context", lookup("worktree")).map((entry) => entry.command), ["argus.sessions.openWorktree"]);
  });

  it("lists every contributed command in the palette except those hidden with when: false", () => {
    const entries = paletteEntries(contributes, lookupFrom({}));
    const all = (contributes.commands ?? []).map((command) => command.command);
    const hidden = ["argus.chat.copyLink", "argus.chat.copyLinkText"];
    // Palette entries that depend on a setting (when: config.x) stay hidden while the setting is off, here unset.
    const gated = (contributes.menus?.commandPalette ?? []).filter((entry) => entry.when?.startsWith("config."));
    const gatedCommands = gated.map((entry) => entry.command);
    assert.deepEqual(entries.map((entry) => entry.command).sort(), all.filter((command) => !hidden.includes(command) && !gatedCommands.includes(command)).sort());
    assert.ok(entries.some((entry) => entry.label === "Argus: Open Control Center"));
    // Turning the setting on shows them, as VS Code does with config.* context keys.
    const settings = Object.fromEntries(gated.map((entry) => [entry.when!.slice("config.".length), true]));
    const enabled = paletteEntries(contributes, lookupFrom({}, settings)).map((entry) => entry.command);
    for (const command of gatedCommands) {
      assert.ok(enabled.includes(command), `${command} shows when its setting is on`);
    }
  });

  it("puts the category in front of a title that lacks it", () => {
    const labels = paletteEntries({ commands: [{ command: "a", title: "Do it", category: "Argus" }, { command: "b", title: "Argus: Do that", category: "Argus" }] }, lookupFrom({})).map((entry) => entry.label);
    assert.deepEqual(labels, ["Argus: Do it", "Argus: Do that"]);
  });

  it("separates groups of a menu and keeps the declared order within a group", () => {
    const menus: Contributes = {
      commands: [{ command: "x", title: "X" }],
      menus: { m: [{ command: "c", group: "2_b@2" }, { command: "a", group: "1_a@2" }, { command: "b", group: "1_a@1" }, { command: "n", group: "navigation" }] }
    };
    const { inline, groups } = splitMenu(menuEntries(menus, "m", lookupFrom({})), "navigation");
    assert.deepEqual(inline.map((entry) => entry.command), ["n"]);
    assert.deepEqual(groups.map((group) => group.map((entry) => entry.command)), [["b", "a"], ["c"]]);
  });
});

describe("keyboard shortcuts", () => {
  it("parses chords per platform and matches key events", () => {
    const win = parseChord("ctrlcmd+shift+p", "win32")!;
    const mac = parseChord("ctrlcmd+shift+p", "darwin")!;
    assert.ok(chordMatches(win, { key: "P", ctrlKey: true, shiftKey: true }));
    assert.ok(!chordMatches(win, { key: "p", ctrlKey: true }));
    assert.ok(chordMatches(mac, { key: "p", metaKey: true, shiftKey: true }));
    assert.ok(chordMatches(parseChord("ctrlcmd+w", "linux")!, { key: "w", control: true }));
    assert.equal(parseChord("ctrl+k ctrl+s", "linux"), undefined);
    assert.ok(chordMatches(parseChord("F1", "linux")!, { key: "F1" }));
  });

  it("picks the key for the platform from contributes.keybindings, after the built-in ones", () => {
    const list = resolveKeybindings([{ command: "x.y", key: "ctrl+alt+k", mac: "cmd+alt+k", when: "view == a" }], "darwin");
    const mine = list.find((binding) => binding.command === "x.y")!;
    assert.deepEqual(mine.chord, { ctrl: false, shift: false, alt: true, meta: true, key: "k" });
    assert.equal(mine.when, "view == a");
    assert.ok(list.some((binding) => binding.builtin && binding.command === "argus.shell.closeTab"));
  });
});

describe("labels and filtering", () => {
  it("splits $(icon) out of text", () => {
    assert.deepEqual(parseCodicons("$(sync~spin) 3 need you $(bell)"), [
      { kind: "icon", id: "sync", modifier: "spin" },
      { kind: "text", text: " 3 need you " },
      { kind: "icon", id: "bell", modifier: undefined }
    ]);
    assert.equal(stripCodicons("$(error) boom"), "boom");
    assert.deepEqual(parseCodicons("cost \\$(5)"), [{ kind: "text", text: "cost $(5)" }]);
  });

  it("filters items by every word, keeps separators only above shown items", () => {
    const items = [
      { handle: 1, label: "Fruit", separator: true },
      { handle: 2, label: "Apple", description: "red" },
      { handle: 3, label: "Banana", detail: "yellow" },
      { handle: 4, label: "Veg", separator: true },
      { handle: 5, label: "Carrot" },
      { handle: 6, label: "$(star) Always", alwaysShow: true }
    ];
    assert.deepEqual(filterHandles(items, ""), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(filterHandles(items, "app"), [1, 2, 4, 6]);
    assert.deepEqual(filterHandles(items, "red"), [4, 6]);
    assert.deepEqual(filterHandles(items, "red", { matchOnDescription: true }), [1, 2, 4, 6]);
    assert.deepEqual(filterHandles(items, "yellow", { matchOnDetail: true }), [1, 3, 4, 6]);
    assert.deepEqual(filterHandles(items, "crt"), [4, 5, 6]);
    assert.deepEqual(filterHandles(items.slice(0, 5), "zzz"), []);
  });
});

describe("status bar order", () => {
  it("sorts by priority, higher further left, on both sides", () => {
    const items = [
      { id: "a", alignment: 1, priority: 1, seq: 1 },
      { id: "b", alignment: 1, priority: 1000, seq: 2 },
      { id: "c", alignment: 2, priority: 5, seq: 3 },
      { id: "d", alignment: 2, priority: 100, seq: 4 },
      { id: "e", alignment: 1, seq: 5 },
      { id: "f", alignment: 1, priority: 1, seq: 0 }
    ];
    const { left, right } = orderStatusItems(items);
    assert.deepEqual(left.map((item) => item.id), ["b", "f", "a", "e"]);
    assert.deepEqual(right.map((item) => item.id), ["d", "c"]);
  });

  it("breaks ties by registration: first one first on the left, last one first on the right", () => {
    const { left, right } = orderStatusItems([
      { id: "l1", alignment: 1, priority: 0, seq: 1 },
      { id: "l2", alignment: 1, priority: 0, seq: 2 },
      { id: "r1", alignment: 2, priority: 0, seq: 3 },
      { id: "r2", alignment: 2, priority: 0, seq: 4 }
    ]);
    assert.deepEqual(left.map((item) => item.id), ["l1", "l2"]);
    assert.deepEqual(right.map((item) => item.id), ["r2", "r1"]);
  });

  it("the shim sends a visible item, updates it, runs its command with its arguments, and drops it on dispose", async () => {
    const host = fakeRuntime();
    const ran: Array<[string, unknown[]]> = [];
    const bar = createStatusBar(host.runtime, (command, args) => void ran.push([command, args]));
    const item = bar.createStatusBarItem(2, 1000) as Record<string, any>;
    item.text = "$(bell) 2";
    assert.equal(host.sent.length, 0, "an item that was never shown draws nothing");
    item.show();
    item.backgroundColor = new ThemeColor("statusBarItem.warningBackground");
    item.tooltip = { value: "2 sessions" };
    item.command = { command: "argus.sessions.showAttention", title: "x", arguments: [1, { a: 2 }] };
    await tick();
    const wire = host.last("statusbar.set");
    assert.equal(wire.text, "$(bell) 2");
    assert.equal(wire.alignment, 2);
    assert.equal(wire.priority, 1000);
    assert.equal(wire.tooltip, "2 sessions");
    assert.equal(wire.clickable, true);
    assert.deepEqual(wire.backgroundColor, { theme: "statusBarItem.warningBackground" });
    assert.equal(host.sent.filter((entry) => entry.method === "statusbar.set").length, 1, "changes in one tick go out together");
    host.emit("statusbar.click", { id: wire.id });
    assert.deepEqual(ran, [["argus.sessions.showAttention", [1, { a: 2 }]]]);
    item.command = "plain.command";
    host.emit("statusbar.click", { id: wire.id });
    assert.deepEqual(ran[1], ["plain.command", []]);
    assert.equal(bar.snapshot().length, 1);
    item.hide();
    await tick();
    assert.equal(host.last("statusbar.set").visible, false);
    item.dispose();
    assert.equal(host.last("statusbar.dispose").id, wire.id);
    assert.equal(bar.snapshot().length, 0);
  });

  it("accepts the (id, alignment, priority) form", () => {
    const bar = createStatusBar(fakeRuntime().runtime, () => {});
    const item = bar.createStatusBarItem("my.item", 1, 7) as Record<string, unknown>;
    assert.equal(item.id, "my.item");
    assert.equal(item.priority, 7);
  });
});

describe("quick pick", () => {
  const folders = () => [{ name: "app", uri: { fsPath: "/work/app" } }, { name: "lib", uri: { fsPath: "/work/lib" } }];

  it("maps handles back to the caller's own item objects", () => {
    const table = new HandleTable<object | string>();
    const item = { label: "x" };
    assert.equal(table.handleFor(item), table.handleFor(item));
    assert.notEqual(table.handleFor(item), table.handleFor({ label: "x" }));
    assert.equal(table.get(table.handleFor(item)), item);
    assert.deepEqual(table.getAll([999]), []);
  });

  it("showQuickPick resolves with the picked object itself", async () => {
    const host = fakeRuntime();
    const api = createQuickInput(host.runtime, folders);
    const items = [{ label: "One", description: "d" }, { label: "Two", kind: -1 }, { label: "Three", detail: "x" }];
    const result = api.showQuickPick(items, { placeHolder: "Pick" });
    await tick();
    const shown = host.last("quickinput.show");
    assert.equal(shown.kind, "pick");
    assert.equal(shown.state.placeholder, "Pick");
    assert.equal(shown.state.items[1].separator, true);
    assert.deepEqual(shown.state.items.map((item: any) => item.label), ["One", "Two", "Three"]);
    host.emit("quickinput.event", { id: shown.id, type: "accept", handles: [shown.state.items[2].handle] });
    assert.equal(await result, items[2]);
    assert.ok(host.last("quickinput.hide"), "the overlay is closed afterwards");
  });

  it("returns strings as strings, undefined when hidden, and an array for canPickMany", async () => {
    const host = fakeRuntime();
    const api = createQuickInput(host.runtime, folders);
    const single = api.showQuickPick(["a", "b"]);
    const first = host.last("quickinput.show");
    host.emit("quickinput.event", { id: first.id, type: "accept", handles: [first.state.items[1].handle] });
    assert.equal(await single, "b");

    const cancelled = api.showQuickPick(["a"]);
    const second = host.last("quickinput.show");
    host.emit("quickinput.event", { id: second.id, type: "hide" });
    assert.equal(await cancelled, undefined);

    const many = api.showQuickPick(["a", "b", "c"], { canPickMany: true });
    const third = host.last("quickinput.show");
    assert.equal(third.state.canSelectMany, true);
    const handles = third.state.items.map((item: any) => item.handle);
    host.emit("quickinput.event", { id: third.id, type: "selection", handles: [handles[0], handles[2]] });
    host.emit("quickinput.event", { id: third.id, type: "accept", handles: [handles[0], handles[2]] });
    assert.deepEqual(await many, ["a", "c"]);
  });

  it("shows a busy picker for a promise of items and fills it in", async () => {
    const host = fakeRuntime();
    const api = createQuickInput(host.runtime, folders);
    let release!: (items: Array<{ label: string }>) => void;
    const result = api.showQuickPick(new Promise<Array<{ label: string }>>((resolve) => (release = resolve)));
    await tick();
    const shown = host.last("quickinput.show");
    assert.equal(shown.state.busy, true);
    assert.deepEqual(shown.state.items, []);
    const loaded = [{ label: "late" }];
    release(loaded);
    await tick();
    const patch = host.last("quickinput.update").patch;
    assert.equal(patch.items[0].label, "late");
    assert.equal(patch.busy, false);
    host.emit("quickinput.event", { id: shown.id, type: "accept", handles: [patch.items[0].handle] });
    assert.equal(await result, loaded[0]);
  });

  it("starts with the items marked picked selected when many can be picked", async () => {
    const host = fakeRuntime();
    const api = createQuickInput(host.runtime, folders);
    void api.showQuickPick([{ label: "a" }, { label: "b", picked: true }], { canPickMany: true });
    await tick();
    const patches = host.sent.filter((entry) => entry.method === "quickinput.update").map((entry) => entry.params.patch);
    const shown = host.last("quickinput.show");
    const selected = patches.map((patch) => patch.selected).find(Boolean) ?? shown.state.selected;
    assert.equal(selected.length, 1);
  });

  it("createQuickPick: properties go out, events come back with the caller's items, accept sees selectedItems", async () => {
    const host = fakeRuntime();
    const api = createQuickInput(host.runtime, folders);
    const pick = api.createQuickPick() as Record<string, any>;
    const item = { label: "$(link-external) Open", choice: "again" };
    const button = { iconPath: new ThemeIcon("refresh"), tooltip: "Refresh" };
    const log: string[] = [];
    pick.title = "Sign in";
    pick.busy = true;
    pick.items = [item, { label: "Cancel", choice: "cancel", buttons: [button] }];
    pick.buttons = [button];
    pick.onDidAccept(() => log.push(`accept:${pick.selectedItems[0].choice}`));
    pick.onDidTriggerButton((clicked: unknown) => log.push(`button:${clicked === button}`));
    pick.onDidTriggerItemButton((event: any) => log.push(`itemButton:${event.button === button}:${event.item.choice}`));
    pick.onDidChangeValue((value: string) => log.push(`value:${value}`));
    pick.onDidHide(() => log.push("hide"));
    pick.show();
    const shown = host.last("quickinput.show");
    assert.equal(shown.state.title, "Sign in");
    assert.equal(shown.state.busy, true);
    assert.deepEqual(shown.state.buttons, [{ icon: { id: "refresh" }, tooltip: "Refresh" }]);
    assert.deepEqual(shown.state.items[1].buttons, [{ icon: { id: "refresh" }, tooltip: "Refresh" }]);
    pick.busy = false;
    pick.placeholder = "go";
    await tick();
    assert.deepEqual(host.last("quickinput.update").patch, { busy: false, placeholder: "go" });
    const [open, cancel] = shown.state.items.map((entry: any) => entry.handle);
    host.emit("quickinput.event", { id: shown.id, type: "value", value: "ab" });
    assert.equal(pick.value, "ab");
    host.emit("quickinput.event", { id: shown.id, type: "active", handles: [cancel] });
    assert.equal(pick.activeItems[0].choice, "cancel");
    host.emit("quickinput.event", { id: shown.id, type: "button", index: 0 });
    host.emit("quickinput.event", { id: shown.id, type: "itemButton", item: cancel, index: 0 });
    host.emit("quickinput.event", { id: shown.id, type: "accept", handles: [open] });
    host.emit("quickinput.event", { id: shown.id, type: "hide" });
    assert.deepEqual(log, ["value:ab", "button:true", "itemButton:true:cancel", "accept:again", "hide"]);
    pick.dispose();
  });

  it("hide() fires onDidHide once and tells the window", () => {
    const host = fakeRuntime();
    const api = createQuickInput(host.runtime, folders);
    const pick = api.createQuickPick() as Record<string, any>;
    let hides = 0;
    pick.onDidHide(() => hides++);
    pick.show();
    pick.hide();
    pick.hide();
    pick.dispose();
    assert.equal(hides, 1);
    assert.ok(host.last("quickinput.hide"));
  });

  it("showInputBox validates as the user types, refuses an invalid accept and resolves the value", async () => {
    const host = fakeRuntime();
    const api = createQuickInput(host.runtime, folders);
    const result = api.showInputBox({ prompt: "Name", password: true, value: "x", validateInput: async (value) => (value.length < 3 ? "too short" : undefined) });
    await tick();
    const shown = host.last("quickinput.show");
    assert.equal(shown.kind, "input");
    assert.equal(shown.state.password, true);
    assert.equal(shown.state.value, "x");
    await tick();
    assert.deepEqual(host.last("quickinput.update").patch.validation, { message: "too short", severity: 3 });
    host.emit("quickinput.event", { id: shown.id, type: "accept", value: "ab" });
    await tick();
    assert.equal(host.sent.some((entry) => entry.method === "quickinput.hide"), false, "an invalid value is not accepted");
    host.emit("quickinput.event", { id: shown.id, type: "value", value: "abcd" });
    await tick();
    assert.equal(host.last("quickinput.update").patch.validation, undefined);
    host.emit("quickinput.event", { id: shown.id, type: "accept", value: "abcd" });
    assert.equal(await result, "abcd");
    assert.ok(host.last("quickinput.hide"));
  });

  it("showInputBox resolves undefined when dismissed, and a cancelled token closes it", async () => {
    const host = fakeRuntime();
    const api = createQuickInput(host.runtime, folders);
    const dismissed = api.showInputBox();
    host.emit("quickinput.event", { id: host.last("quickinput.show").id, type: "hide" });
    assert.equal(await dismissed, undefined);
    const source = new EventEmitter<void>();
    const token = { isCancellationRequested: false, onCancellationRequested: (listener: () => unknown) => source.event(listener) };
    const cancelled = api.showInputBox({}, token);
    source.fire();
    assert.equal(await cancelled, undefined);
  });

  it("showWorkspaceFolderPick returns the folder object", async () => {
    const host = fakeRuntime();
    const list = folders();
    const api = createQuickInput(host.runtime, () => list);
    const result = api.showWorkspaceFolderPick({ placeHolder: "Where?" });
    await tick();
    const shown = host.last("quickinput.show");
    assert.equal(shown.state.placeholder, "Where?");
    assert.deepEqual(shown.state.items.map((item: any) => [item.label, item.description]), [["app", "/work/app"], ["lib", "/work/lib"]]);
    host.emit("quickinput.event", { id: shown.id, type: "accept", handles: [shown.state.items[1].handle] });
    assert.equal(await result, list[1]);
    assert.equal(await createQuickInput(host.runtime, () => undefined).showWorkspaceFolderPick(), undefined);
  });
});

describe("tree views", () => {
  interface Node { name: string; children?: Node[] }
  const make = () => {
    const leaf: Node = { name: "leaf" };
    const group: Node = { name: "group", children: [leaf] };
    const roots = [group];
    const changed = new EventEmitter<Node | Node[] | undefined>();
    const provider = {
      onDidChangeTreeData: changed.event,
      getChildren: (element?: Node) => (element ? element.children ?? [] : roots),
      getTreeItem: (node: Node) => ({ label: node.name, description: "d", collapsibleState: node.children ? 2 : 0, contextValue: node.children ? "group" : "session x", iconPath: new ThemeIcon("bell", new ThemeColor("charts.blue")), command: node.children ? undefined : { command: "open", title: "Open", arguments: [node] } })
    };
    return { leaf, group, roots, changed, provider };
  };

  it("serves children by handle and runs commands with the original element objects", async () => {
    const host = fakeRuntime();
    const ran: Array<[string, unknown[]]> = [];
    const trees = createTrees(host.runtime, (command, args) => void ran.push([command, args]));
    const { leaf, group, provider } = make();
    const view = trees.createTreeView("v", { treeDataProvider: provider });
    assert.equal(host.last("tree.register").viewId, "v");
    host.emit("tree.event", { viewId: "v", type: "children", requestId: 1 });
    await tick();
    const roots = host.last("tree.reply");
    assert.equal(roots.requestId, 1);
    assert.equal(roots.items[0].label, "group");
    assert.deepEqual(roots.items[0].icon, { id: "bell", color: "charts.blue" });
    assert.equal(roots.items[0].collapsible, 2);
    host.emit("tree.event", { viewId: "v", type: "children", requestId: 2, handle: roots.items[0].handle });
    await tick();
    const kids = host.last("tree.reply");
    assert.equal(kids.items[0].label, "leaf");
    assert.equal(kids.items[0].hasCommand, true);
    host.emit("tree.event", { viewId: "v", type: "click", handle: kids.items[0].handle });
    host.emit("tree.event", { viewId: "v", type: "run", command: "rename", handle: kids.items[0].handle });
    host.emit("tree.event", { viewId: "v", type: "run", command: "refresh" });
    await tick();
    assert.equal(ran[0][1][0], leaf);
    assert.equal(ran[1][1][0], leaf);
    assert.deepEqual(ran[2], ["refresh", []]);
    const selections: unknown[] = [];
    (view.onDidChangeSelection as (listener: (event: any) => void) => unknown)((event) => selections.push(...event.selection));
    host.emit("tree.event", { viewId: "v", type: "selection", handles: [roots.items[0].handle] });
    assert.equal(selections[0], group);
    assert.equal((view.selection as unknown[])[0], group);
    (view.dispose as () => void)();
    assert.equal(host.last("tree.dispose").viewId, "v");
  });

  it("refreshes the whole tree for undefined and one element when it is known", async () => {
    const host = fakeRuntime();
    const trees = createTrees(host.runtime, () => {});
    const { leaf, changed, provider } = make();
    trees.createTreeView("v", { treeDataProvider: provider });
    host.emit("tree.event", { viewId: "v", type: "children", requestId: 1 });
    await tick();
    const handle = host.last("tree.reply").items[0].handle;
    changed.fire(undefined);
    assert.deepEqual(host.last("tree.refresh"), { viewId: "v" });
    host.emit("tree.event", { viewId: "v", type: "children", requestId: 2 });
    await tick();
    const again = host.last("tree.reply").items[0].handle;
    assert.equal(again, handle, "the same element keeps its handle across a refresh");
    changed.fire({ name: "never shown" });
    assert.deepEqual(host.last("tree.refresh"), { viewId: "v" }, "an unknown element refreshes everything");
    host.emit("tree.event", { viewId: "v", type: "children", requestId: 3, handle: again });
    await tick();
    const leafHandle = host.last("tree.reply").items[0].handle;
    changed.fire(leaf);
    assert.deepEqual(host.last("tree.refresh"), { viewId: "v", handle: leafHandle });
  });

  it("sends title, description, message and badge changes", () => {
    const host = fakeRuntime();
    const trees = createTrees(host.runtime, () => {});
    const view = trees.createTreeView("v", { treeDataProvider: make().provider }) as Record<string, any>;
    view.badge = { value: 3, tooltip: "3 need you" };
    view.message = "hello";
    assert.deepEqual(host.last("tree.props").props, { badge: { value: 3, tooltip: "3 need you" }, message: "hello" });
    assert.equal(view.badge.value, 3);
  });

  it("forgets elements two full refreshes old but not the previous generation", () => {
    const handles = new GenerationHandles<object>();
    const a = {};
    const h = handles.handleFor(a);
    handles.nextGeneration();
    assert.equal(handles.get(h), a);
    handles.nextGeneration();
    assert.equal(handles.get(h), undefined);
  });

  it("the window page's tree model keeps what the user opened across a refresh", async () => {
    const data: Record<string, any[]> = {
      root: [{ handle: 1, id: "g", label: "Group", collapsible: 1, hasCommand: false }],
      "1": [{ handle: 2, label: "Child", collapsible: 0, hasCommand: false }]
    };
    let generation = 0;
    const request = async (type: string, params: { handle?: number }) => {
      if (type === "children") {
        // A full refresh gives new handles; the model must key on the path.
        const base = generation * 10;
        const list = params.handle === undefined ? data.root : data[String(params.handle - base)];
        return { items: (list ?? []).map((item) => ({ ...item, handle: item.handle + base })) };
      }
      return { item: { handle: params.handle, label: "Renamed", collapsible: 0, hasCommand: false } };
    };
    let changes = 0;
    const model = new TreeModel(request as never, () => changes++);
    await model.refresh();
    assert.deepEqual(model.rows().map((row) => row.node.item.label), ["Group"]);
    await model.toggle(model.roots![0]);
    assert.deepEqual(model.rows().map((row) => [row.node.item.label, row.depth]), [["Group", 0], ["Child", 1]]);
    generation = 1;
    await model.refresh();
    assert.deepEqual(model.rows().map((row) => row.node.item.label), ["Group", "Child"]);
    assert.equal(model.rows()[1].node.item.handle, 12);
    await model.refreshElement(12);
    assert.equal(model.rows()[1].node.item.label, "Renamed");
    assert.ok(changes > 0);
  });

  it("gives siblings with the same label and no id distinct keys", async () => {
    const request = async () => ({ items: [0, 1, 2].map((handle) => ({ handle, label: "New chat", collapsible: 0, hasCommand: false })) });
    const model = new TreeModel(request as never, () => {});
    await model.refresh();
    const keys = model.rows().map((row) => row.node.key);
    assert.equal(new Set(keys).size, 3, keys.join(","));
    await model.refresh();
    assert.deepEqual(model.rows().map((row) => row.node.key), keys);
  });
});

describe("withProgress", () => {
  it("reports start, increments and end, and cancels the token when the window asks", async () => {
    const host = fakeRuntime();
    const withProgress = createProgress(host.runtime);
    let cancelled = false;
    const result = await withProgress({ location: 15, title: "Working", cancellable: true }, async (progress, token) => {
      token.onCancellationRequested(() => (cancelled = true));
      progress.report({ message: "half", increment: 50 });
      const start = host.last("progress.start");
      assert.deepEqual([start.kind, start.title, start.cancellable], ["notification", "Working", true]);
      host.emit("progress.cancel", { id: start.id });
      assert.equal(token.isCancellationRequested, true);
      return 42;
    });
    assert.equal(result, 42);
    assert.equal(cancelled, true);
    assert.deepEqual(host.last("progress.report"), { id: host.last("progress.start").id, message: "half", increment: 50 });
    assert.equal(host.last("progress.end").id, host.last("progress.start").id);
  });

  it("ends the progress when the task throws, and treats a view location as a view", async () => {
    const host = fakeRuntime();
    const withProgress = createProgress(host.runtime);
    await assert.rejects(withProgress({ location: { viewId: "argusSessions" } }, () => Promise.reject(new Error("boom"))), /boom/);
    assert.equal(host.last("progress.start").kind, "view");
    assert.equal(host.last("progress.start").cancellable, false);
    assert.ok(host.last("progress.end"));
  });
});

describe("native notifications", () => {
  it("only when the window is not focused, supported and not switched off", () => {
    assert.equal(shouldNotify({ windowFocused: false, supported: true, disabled: false }), true);
    assert.equal(shouldNotify({ windowFocused: true, supported: true, disabled: false }), false);
    assert.equal(shouldNotify({ windowFocused: false, supported: false, disabled: false }), false);
    assert.equal(shouldNotify({ windowFocused: false, supported: true, disabled: true }), false);
  });

  it("titles by severity, drops the Argus: prefix and caps the length", () => {
    assert.deepEqual(notificationFor({ severity: "error", message: "Argus: it broke", detail: "why" }), { title: "Argus: error", body: "it broke\nwhy" });
    assert.equal(notificationFor({ severity: "info", message: "x".repeat(500) }).body.length, 240);
    assert.equal(notificationFor({ severity: "warning", message: "m" }).title, "Argus: warning");
  });
});
