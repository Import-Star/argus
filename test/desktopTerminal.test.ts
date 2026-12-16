// Terminal pieces that need no Electron and no node-pty: what shell, arguments, environment and folder a terminal
// gets, the output kept for a reloaded page, which keys the app keeps from a shell, the main-process terminal
// manager against a fake pty, and the terminal shim against a fake host.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { parseChord, terminalKeepsKey } from "../desktop/shared/keybinding.ts";
import { defaultShell, exitNotice, resolveLaunch, Scrollback } from "../desktop/shared/terminal.ts";
import type { LaunchContext } from "../desktop/shared/terminal.ts";
import { hasCommandOnPath, resolveCommandOnPath, TerminalManager } from "../desktop/main/terminals.ts";
import type { Pty } from "../desktop/main/terminals.ts";
import type { Runtime } from "../desktop/shim/runtime.ts";
import { createTabs } from "../desktop/shim/tabs.ts";
import { createTerminals, specOf } from "../desktop/shim/terminals.ts";
import { Uri } from "../desktop/shim/types.ts";

const context = (over: Partial<LaunchContext> = {}): LaunchContext => ({
  platform: "linux",
  env: { PATH: "/usr/bin", SHELL: "/bin/fish", HOME: "/home/a", ELECTRON_RUN_AS_NODE: "1" },
  home: "/home/a",
  folder: "/work/proj",
  hasCommand: () => false,
  isDirectory: () => true,
  ...over
});

describe("which shell a terminal runs", () => {
  it("uses $SHELL on Linux and a login shell on macOS", () => {
    assert.deepEqual(defaultShell(context()), { file: "/bin/fish", args: [] });
    assert.deepEqual(defaultShell(context({ platform: "darwin" })), { file: "/bin/fish", args: ["-l"] });
    assert.deepEqual(defaultShell(context({ platform: "darwin", env: {} })), { file: "/bin/zsh", args: ["-l"] });
    assert.deepEqual(defaultShell(context({ env: {} })), { file: "/bin/bash", args: [] });
  });

  it("uses pwsh on Windows when it is installed, else Windows PowerShell", () => {
    assert.equal(defaultShell(context({ platform: "win32", hasCommand: (name) => name === "pwsh" })).file, "pwsh.exe");
    assert.equal(defaultShell(context({ platform: "win32" })).file, "powershell.exe");
  });

  it("prefers the extension's shellPath, then the setting, then the default", () => {
    assert.deepEqual(
      [resolveLaunch({ shellPath: "wsl.exe", shellArgs: ["-d", "Ubuntu"] }, { shell: "zsh", args: ["-l"] }, context())].map((l) => [l.file, l.args]),
      [["wsl.exe", ["-d", "Ubuntu"]]]
    );
    const configured = resolveLaunch({}, { shell: " /usr/bin/zsh ", args: ["-l"] }, context());
    assert.deepEqual([configured.file, configured.args], ["/usr/bin/zsh", ["-l"]]);
    assert.equal(resolveLaunch({}, {}, context()).file, "/bin/fish");
    // A bare shellPath does not inherit the setting's arguments (they belong to the setting's shell).
    assert.deepEqual(resolveLaunch({ shellPath: "claude" }, { shell: "zsh", args: ["-l"] }, context()).args, []);
  });
});

describe("a terminal's environment and folder", () => {
  it("merges the app's environment with the extension's, null removes, and sets the terminal variables", () => {
    const launch = resolveLaunch({ env: { A: "1", PATH: null, HOME: "/elsewhere" } }, {}, context());
    assert.equal(launch.env.A, "1");
    assert.equal(launch.env.PATH, undefined);
    assert.equal(launch.env.HOME, "/elsewhere");
    assert.equal(launch.env.TERM, "xterm-256color");
    assert.equal(launch.env.COLORTERM, "truecolor");
    assert.equal(launch.env.ELECTRON_RUN_AS_NODE, undefined);
  });

  it("strictEnv starts from nothing", () => {
    const launch = resolveLaunch({ strictEnv: true, env: { ONLY: "x" } }, {}, context());
    assert.deepEqual(launch.env, { ONLY: "x" });
  });

  it("starts in the given folder, else the window's folder, else home, and falls back when it is missing", () => {
    assert.equal(resolveLaunch({ cwd: "/x/y" }, {}, context()).cwd, "/x/y");
    assert.equal(resolveLaunch({}, {}, context()).cwd, "/work/proj");
    assert.equal(resolveLaunch({}, {}, context({ folder: undefined })).cwd, "/home/a");
    assert.equal(resolveLaunch({ cwd: "/gone" }, {}, context({ isDirectory: (folder) => folder !== "/gone" })).cwd, "/work/proj");
    assert.equal(resolveLaunch({ cwd: "relative/dir" }, {}, context()).cwd, "/work/proj");
  });

  it("turns createTerminal's options (a Uri cwd, shellArgs) into the wire spec", () => {
    const spec = specOf({ name: "n", cwd: Uri.file("/a/b"), shellPath: "sh", shellArgs: ["-c", "x"], strictEnv: true, env: { K: "v" }, hideFromUser: true, color: "red" });
    assert.deepEqual(spec, { name: "n", cwd: Uri.file("/a/b").fsPath, shellPath: "sh", shellArgs: ["-c", "x"], strictEnv: true, env: { K: "v" } });
    assert.equal(specOf({ cwd: "/plain" }).cwd, "/plain");
  });
});

describe("scrollback and key handling", () => {
  it("keeps the newest output within its limit", () => {
    const scrollback = new Scrollback(10);
    scrollback.add("aaaaaa");
    scrollback.add("bbbbbb");
    scrollback.add("cc");
    assert.equal(scrollback.text(), "bbbbbbcc");
    scrollback.add("0123456789ABC");
    assert.equal(scrollback.text(), "3456789ABC");
  });

  it("says how a process ended", () => {
    assert.match(exitNotice(3), /Process exited with code 3/);
    assert.match(exitNotice(undefined), /Process exited/);
  });

  it("leaves Ctrl+W, Ctrl+S and Ctrl+O to the shell but keeps shifted shortcuts and Cmd on macOS", () => {
    const chord = (text: string, platform = "linux") => parseChord(text, platform)!;
    assert.equal(terminalKeepsKey(chord("ctrl+w"), "linux"), true);
    assert.equal(terminalKeepsKey(chord("ctrl+s"), "win32"), true);
    assert.equal(terminalKeepsKey(chord("ctrl+shift+p"), "linux"), false);
    assert.equal(terminalKeepsKey(chord("f1"), "linux"), false);
    assert.equal(terminalKeepsKey(chord("ctrlcmd+w", "darwin"), "darwin"), false);
  });

  it("gives Ctrl+` (hide the panel) and Ctrl+P (Go to File) to the app even inside a terminal", () => {
    const chord = (text: string, platform = "linux") => parseChord(text, platform)!;
    assert.equal(terminalKeepsKey(chord("ctrl+`"), "linux"), false);
    assert.equal(terminalKeepsKey(chord("ctrl+`", "win32"), "win32"), false);
    assert.equal(terminalKeepsKey(chord("ctrl+p"), "win32"), false);
    assert.equal(terminalKeepsKey(chord("ctrl+shift+`"), "linux"), false);
    // Other Ctrl keys still go to the shell.
    assert.equal(terminalKeepsKey(chord("ctrl+n"), "linux"), true);
  });
});

class FakePty implements Pty {
  pid = 4242;
  written: string[] = [];
  killed = false;
  size: [number, number] = [0, 0];
  private dataListener: (data: string) => void = () => {};
  private exitListener: (event: { exitCode: number }) => void = () => {};
  onData(listener: (data: string) => void) {
    this.dataListener = listener;
  }
  onExit(listener: (event: { exitCode: number }) => void) {
    this.exitListener = listener;
  }
  write(data: string) {
    this.written.push(data);
  }
  resize(cols: number, rows: number) {
    this.size = [cols, rows];
  }
  kill() {
    this.killed = true;
  }
  emit(data: string) {
    this.dataListener(data);
  }
  exit(code: number) {
    this.exitListener({ exitCode: code });
  }
}

function manager() {
  const ptys: FakePty[] = [];
  const launches: any[] = [];
  const toShell: Array<[string, any]> = [];
  const toHost: Array<[string, any]> = [];
  const terminals = new TerminalManager(
    { toShell: (name, params) => toShell.push([name, params]), toHost: (name, params) => toHost.push([name, params]) },
    {
      settings: () => ({ shell: "/bin/testsh" }),
      folder: () => process.cwd(),
      spawn: (launch) => {
        launches.push(launch);
        const pty = new FakePty();
        ptys.push(pty);
        return pty;
      }
    }
  );
  return { terminals, ptys, launches, toShell, toHost };
}
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

describe("TerminalManager (fake pty)", () => {
  it("starts the configured shell, batches output to the page and keeps it for a reloaded page", async () => {
    const { terminals, ptys, launches, toShell } = manager();
    terminals.create("t1", { name: "x" });
    assert.equal(launches[0].file, "/bin/testsh");
    ptys[0].emit("he");
    ptys[0].emit("llo");
    await tick();
    assert.deepEqual(toShell, [["terminal.data", { id: "t1", data: "hello" }]]);
    assert.equal(terminals.scrollback("t1"), "hello");
    assert.equal(await terminals.pid("t1"), 4242);
  });

  it("tells the host once about the first keystroke, but not about sendText", () => {
    const { terminals, ptys, toHost } = manager();
    terminals.create("t1", {});
    terminals.input("t1", "echo\r", false);
    assert.deepEqual(toHost, []);
    terminals.input("t1", "a");
    terminals.input("t1", "b");
    assert.deepEqual(toHost, [["terminal.interacted", { id: "t1" }]]);
    assert.deepEqual(ptys[0].written, ["echo\r", "a", "b"]);
  });

  it("resizes, ignoring nonsense sizes, and reports an exit to the page and the host", async () => {
    const { terminals, ptys, toShell, toHost } = manager();
    terminals.create("t1", {});
    terminals.resize("t1", 100, 30);
    terminals.resize("t1", 0, 30);
    assert.deepEqual(ptys[0].size, [100, 30]);
    ptys[0].emit("bye");
    ptys[0].exit(3);
    assert.deepEqual(toShell.map(([name]) => name), ["terminal.data", "terminal.exit"]);
    assert.equal(toShell[1][1].code, 3);
    assert.deepEqual(toHost, [["terminal.exit", { id: "t1", code: 3 }]]);
    assert.equal(terminals.size, 0);
  });

  it("kill ends a terminal quietly: no exit event after it", async () => {
    const { terminals, ptys, toShell, toHost } = manager();
    terminals.create("t1", {});
    ptys[0].pid = 0x7fffffff; // no such process: the tree kill finds nothing to do
    await terminals.kill("t1");
    ptys[0].exit(1);
    ptys[0].emit("late");
    await tick();
    assert.equal(ptys[0].killed, true);
    assert.deepEqual([toShell, toHost], [[], []]);
    assert.equal(terminals.has("t1"), false);
  });

  it("reports a shell that cannot start", () => {
    const failing = new TerminalManager({ toShell: () => {}, toHost: () => {} }, { settings: () => ({}), folder: () => undefined, spawn: () => { throw new Error("ENOENT"); } });
    assert.throws(() => failing.create("t1", {}), /Could not start .*ENOENT/);
    assert.equal(failing.size, 0);
  });
});

function fakeHost() {
  const calls: Array<{ method: string; params: any; ui?: boolean }> = [];
  const handlers = new Map<string, Array<(params: any) => void>>();
  const runtime: Runtime = {
    async call(method, params, options) {
      calls.push({ method, params, ui: options?.ui });
      return (method === "terminal.create" ? { pid: 77 } : undefined) as any;
    },
    notify: (method, params) => void calls.push({ method, params }),
    on(name, handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      return { dispose: () => handlers.set(name, (handlers.get(name) ?? []).filter((h) => h !== handler)) };
    },
    log: () => {}
  };
  return { runtime, calls, push: (name: string, params: unknown) => (handlers.get(name) ?? []).forEach((h) => h(params)), sent: (name: string) => calls.filter((c) => c.method === name) };
}

const created: Array<{ dispose(): void }> = [];
function setup() {
  const host = fakeHost();
  const tabs = createTabs(host.runtime);
  const errors: string[] = [];
  const terminals = createTerminals(host.runtime, { showError: (message) => errors.push(message) });
  created.push(terminals, tabs);
  return { host, tabs, terminals, errors, window: terminals.window as any };
}

describe("terminal shim", () => {
  afterEach(() => {
    for (const item of created.splice(0)) {
      item.dispose();
    }
  });

  it("creates a terminal: stable identity, events, no editor tab, process id", async () => {
    const { host, tabs, window } = setup();
    const opened: any[] = [];
    window.onDidOpenTerminal((terminal: any) => opened.push(terminal));
    const terminal = window.createTerminal({ name: "Install", shellPath: "sh", shellArgs: ["-c", "true"], cwd: Uri.file("/w") });
    assert.equal(terminal.name, "Install");
    assert.deepEqual(opened, [terminal]);
    assert.deepEqual(window.terminals, [terminal]);
    assert.equal(window.terminals[0], terminal, "the same object every time");
    assert.equal(tabs.group.tabs.length, 0, "a panel terminal is not in tabGroups");
    assert.equal(await terminal.processId, 77);
    // The tab opens in the page before the process starts, in that order.
    assert.deepEqual(host.calls.map((c) => c.method), ["terminal.open", "terminal.create"]);
    assert.deepEqual(host.sent("terminal.create")[0].params.spec, { name: "Install", cwd: Uri.file("/w").fsPath, shellPath: "sh", shellArgs: ["-c", "true"], env: undefined, strictEnv: undefined });
    assert.equal(terminal.exitStatus, undefined);
    assert.equal(terminal.state.isInteractedWith, false);
  });

  it("accepts createTerminal(name, shellPath, shellArgs) and a bare call", () => {
    const { host, window } = setup();
    window.createTerminal("a", "zsh", ["-l"]);
    window.createTerminal();
    const specs = host.sent("terminal.create").map((call) => call.params.spec);
    assert.deepEqual([specs[0].name, specs[0].shellPath, specs[0].shellArgs, specs[1].name], ["a", "zsh", ["-l"], undefined]);
    assert.equal(window.terminals[1].name, "Terminal");
  });

  it("show() makes it the active tab and terminal; sendText adds a newline unless told not to", () => {
    const { host, tabs, window } = setup();
    const events: any[] = [];
    window.onDidChangeActiveTerminal((terminal: any) => events.push(terminal));
    const one = window.createTerminal("one");
    const two = window.createTerminal("two");
    assert.equal(window.activeTerminal, undefined);
    two.show();
    assert.equal(window.activeTerminal, two);
    assert.equal(tabs.group.activeTab, undefined);
    one.show(true);
    assert.equal(window.activeTerminal, two, "preserveFocus leaves the focus alone");
    one.show();
    assert.deepEqual(events, [two, one]);
    one.sendText("ls");
    one.sendText("partial", false);
    assert.deepEqual(host.sent("terminal.write").map((call) => call.params), [{ id: "terminal-1", data: "ls\r" }, { id: "terminal-1", data: "partial" }]);
  });

  it("showing a terminal leaves the editor tabs and the active editor alone", () => {
    const { host, tabs, window } = setup();
    const editorTab = { label: "a.ts", input: {}, group: tabs.group, isActive: false, isDirty: false, isPinned: false, isPreview: false };
    tabs.track(editorTab, { saved: () => undefined, replay: () => {} }, { activate: true });
    const changes: any[] = [];
    tabs.activeChanged.event((tab: any) => changes.push(tab));
    const terminal = window.createTerminal("one");
    terminal.show();
    host.push("terminal.viewState", { id: "terminal-1", active: true });
    assert.equal(tabs.group.activeTab, editorTab, "the editor is still the active tab");
    assert.deepEqual(changes, []);
    assert.equal(window.activeTerminal, terminal);
  });

  it("the page switching to a terminal's tab makes it active", () => {
    const { host, window } = setup();
    const one = window.createTerminal("one");
    window.createTerminal("two");
    host.push("terminal.viewState", { id: "terminal-1", active: true });
    assert.equal(window.activeTerminal, one);
  });

  it("an exit sets exitStatus before onDidCloseTerminal fires and removes the tab", () => {
    const { host, tabs, window } = setup();
    const seen: any[] = [];
    window.onDidCloseTerminal((terminal: any) => seen.push([terminal.name, terminal.exitStatus]));
    const terminal = window.createTerminal("job");
    host.push("terminal.exit", { id: "terminal-1", code: 2 });
    assert.deepEqual(seen, [["job", { code: 2, reason: 2 }]]);
    assert.equal(terminal.exitStatus.code, 2);
    assert.equal(tabs.group.tabs.length, 0);
    assert.deepEqual(window.terminals, []);
    // Late events for it are ignored.
    host.push("terminal.exit", { id: "terminal-1", code: 5 });
    assert.equal(seen.length, 1);
  });

  it("dispose and the page closing the tab kill the process and report the reason", () => {
    const { host, window } = setup();
    const reasons: number[] = [];
    window.onDidCloseTerminal((terminal: any) => reasons.push(terminal.exitStatus.reason));
    const one = window.createTerminal("one");
    window.createTerminal("two");
    one.dispose();
    one.dispose();
    host.push("terminal.closeRequest", { id: "terminal-2" });
    assert.deepEqual(reasons, [4, 3]);
    assert.deepEqual(host.sent("terminal.kill").map((call) => call.params.id), ["terminal-1", "terminal-2"]);
    assert.deepEqual(host.sent("terminal.close").map((call) => call.params.id), ["terminal-1", "terminal-2"]);
  });

  it("interaction fires onDidChangeTerminalState once", () => {
    const { host, window } = setup();
    const states: boolean[] = [];
    window.onDidChangeTerminalState((terminal: any) => states.push(terminal.state.isInteractedWith));
    window.createTerminal("one");
    host.push("terminal.interacted", { id: "terminal-1" });
    host.push("terminal.interacted", { id: "terminal-1" });
    assert.deepEqual(states, [true]);
  });

  it("hideFromUser has no tab until it is shown", () => {
    const { host, tabs, window } = setup();
    const hidden = window.createTerminal({ name: "bg", hideFromUser: true });
    assert.equal(tabs.group.tabs.length, 0);
    assert.equal(host.sent("terminal.open").length, 0);
    assert.equal(host.sent("terminal.create")[0].ui, false);
    hidden.show();
    assert.equal(host.sent("terminal.open").length, 1);
  });

  it("is not saved in the layout, and replays itself to a reloaded page", () => {
    const { host, tabs, terminals, window } = setup();
    window.createTerminal("one").show();
    assert.deepEqual(tabs.snapshot().tabs, []);
    host.calls.length = 0;
    terminals.replay();
    assert.equal(host.sent("terminal.open")[0].params.replay, true);
    assert.equal(host.sent("terminal.open")[0].params.active, true);
  });

  it("a process that cannot start closes the terminal and shows the error", async () => {
    const host = fakeHost();
    host.runtime.call = async (method: string) => {
      if (method === "terminal.create") {
        throw new Error("Could not start nope");
      }
      return undefined as any;
    };
    const tabs = createTabs(host.runtime);
    const errors: string[] = [];
    const terminals = createTerminals(host.runtime, { showError: (message) => errors.push(message) });
    created.push(terminals, tabs);
    const window = terminals.window as any;
    const terminal = window.createTerminal("bad");
    assert.equal(await terminal.processId, undefined);
    await tick();
    assert.match(errors[0], /Could not start nope/);
    assert.equal(terminal.exitStatus.reason, 2);
    assert.equal(tabs.group.tabs.length, 0);
  });

  it("an extension terminal (Pseudoterminal) is refused clearly", () => {
    const { window } = setup();
    assert.throws(() => window.createTerminal({ name: "x", pty: {} }), /not available in Argus Desktop/);
  });
});

describe("resolveCommandOnPath", () => {
  it("finds a bare name through PATHEXT on Windows, and leaves unknown names alone", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "argus-path-test-"));
    try {
      fs.writeFileSync(path.join(dir, "fakeshell.exe"), "");
      fs.writeFileSync(path.join(dir, "tool.cmd"), "");
      const env = { PATH: ["/nowhere", dir].join(path.delimiter), PATHEXT: ".com;.exe;.cmd" };
      assert.equal(resolveCommandOnPath("fakeshell", env, "win32"), path.join(dir, "fakeshell.exe"));
      assert.equal(resolveCommandOnPath("tool.cmd", env, "win32"), path.join(dir, "tool.cmd"));
      assert.equal(resolveCommandOnPath("tool", env, "win32"), path.join(dir, "tool.cmd"));
      assert.equal(resolveCommandOnPath("missing", env, "win32"), undefined);
      assert.equal(hasCommandOnPath("fakeshell", env, "win32"), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
