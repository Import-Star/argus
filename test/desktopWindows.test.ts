// Multiple windows in one process (the pure parts): argus:// links, the login-shell PATH, the fan-out between
// hosts, recent folders and window bounds, settings import, log rotation and desktop-only commands.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { argusLinksIn, folderKey, linkFolder, rewriteArgusUri, routeLink } from "../desktop/shared/argusUri.ts";
import { desktopCommands, mergeDesktopPackage } from "../desktop/shared/desktopPackage.ts";
import { HostHub } from "../desktop/main/hostHub.ts";
import type { HostLink } from "../desktop/main/hostHub.ts";
import { LogFiles } from "../desktop/main/logFiles.ts";
import { applyLoginShellPath, mergePaths, parseShellPath, PATH_END, PATH_START } from "../desktop/main/loginShell.ts";
import { BoundsStore, fitBounds, parseBounds, RecentFolders } from "../desktop/main/recentFolders.ts";
import { argusSettingsFrom, mergeImports, vscodeSettingsPaths } from "../desktop/main/settingsImport.ts";
import { parseArgs } from "../desktop/main/options.ts";
import { Uri } from "../desktop/shim/types.ts";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "argus-windows-test-"));

describe("argus:// links", () => {
  it("moves the authority into the path so the extension sees /new-agent", () => {
    assert.equal(rewriteArgusUri("argus://new-agent?prompt=hi&cwd=%2Fwork"), "argus:///new-agent?prompt=hi&cwd=%2Fwork");
    assert.equal(rewriteArgusUri("argus://new-agent/?prompt=hi"), "argus:///new-agent?prompt=hi");
    assert.equal(rewriteArgusUri("argus:///new-agent?x=1"), "argus:///new-agent?x=1");
    assert.equal(rewriteArgusUri("argus://new-agent"), "argus:///new-agent");
    assert.equal(rewriteArgusUri("argus://new-agent/sub#frag"), "argus:///new-agent/sub#frag");
    assert.equal(rewriteArgusUri("https://example.com"), undefined);
    assert.equal(rewriteArgusUri("argus://"), undefined);
  });

  it("gives the shim's Uri the path /new-agent and the query", () => {
    const uri = Uri.parse(rewriteArgusUri("argus://new-agent?prompt=hi&cwd=%2Fwork")!);
    assert.equal(uri.path, "/new-agent");
    assert.equal(uri.authority, "");
    assert.equal(new URLSearchParams(uri.query).get("cwd"), "/work");
    // What the extension does with it.
    assert.equal(Uri.parse("argus://new-agent?x").path, "", "without the rewrite the path is empty");
  });

  it("finds links in a command line and ignores everything else", () => {
    assert.deepEqual(argusLinksIn(["electron", "--folder", "x", "argus://new-agent?prompt=a", "ARGUS://new-agent/?b=1", "http://x"]), ["argus:///new-agent?prompt=a", "argus:///new-agent?b=1"]);
  });

  it("routes to the window of the link's folder, the deepest first, else the focused window", () => {
    const windows = [
      { id: "w1", folder: path.resolve("/repos/app"), focused: false },
      { id: "w2", folder: path.resolve("/repos/app/packages/api"), focused: false },
      { id: "w3", folder: undefined, focused: true }
    ];
    const link = (cwd: string) => `argus:///new-agent?cwd=${encodeURIComponent(path.resolve(cwd))}`;
    assert.equal(routeLink(link("/repos/app"), windows), "w1");
    assert.equal(routeLink(link("/repos/app/packages/api/src"), windows), "w2");
    assert.equal(routeLink(link("/repos/app/docs"), windows), "w1");
    assert.equal(routeLink(link("/elsewhere"), windows), "w3");
    assert.equal(routeLink("argus:///new-agent", windows), "w3");
    assert.equal(routeLink("argus:///new-agent?folder=" + encodeURIComponent(path.resolve("/repos/app")), windows), "w1");
    assert.equal(routeLink("argus:///new-agent", windows.map((w) => ({ ...w, focused: false }))), "w1", "no focus: the first window");
    assert.equal(routeLink("argus:///new-agent", []), undefined);
    assert.equal(linkFolder("argus:///new-agent?cwd=%2Fa"), "/a");
  });

  it("does not match a sibling folder that merely shares a prefix", () => {
    const windows = [{ id: "w1", folder: path.resolve("/repos/app"), focused: false }, { id: "w2", folder: undefined, focused: true }];
    assert.equal(routeLink(`argus:///x?cwd=${encodeURIComponent(path.resolve("/repos/app2"))}`, windows), "w2");
  });

  it("compares folders case-insensitively on Windows and macOS only", () => {
    assert.equal(folderKey("C:\\Work\\App\\", "win32"), folderKey("c:\\work\\app", "win32"));
    assert.notEqual(folderKey("/Work/App", "linux"), folderKey("/work/app", "linux"));
    assert.equal(folderKey("/Work/App", "darwin"), folderKey("/work/app", "darwin"));
  });
});

describe("login shell PATH", () => {
  it("reads the PATH between the sentinels whatever the rc files print", () => {
    assert.equal(parseShellPath(`motd\nwelcome\n${PATH_START}/usr/local/bin:/usr/bin${PATH_END}\nbye`), "/usr/local/bin:/usr/bin");
    assert.equal(parseShellPath(`${PATH_START}old${PATH_END} ${PATH_START}/new:/bin${PATH_END}`), "/new:/bin");
  });
  it("gives undefined for missing, empty or broken output", () => {
    assert.equal(parseShellPath(""), undefined);
    assert.equal(parseShellPath(`${PATH_START}/bin`), undefined);
    assert.equal(parseShellPath(`${PATH_START}${PATH_END}`), undefined);
    assert.equal(parseShellPath(`${PATH_START}/a\n/b${PATH_END}`), undefined);
  });
  it("puts the shell's entries first and drops duplicates", () => {
    assert.equal(mergePaths("/opt/bin:/usr/bin", "/usr/bin:/bin", ":"), "/opt/bin:/usr/bin:/bin");
    assert.equal(mergePaths("/a", undefined, ":"), "/a");
  });
  it("runs $SHELL -ilc with a 5s timeout and merges; falls back silently", async () => {
    const calls: Array<{ file: string; args: string[]; timeout: number }> = [];
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };
    const changed = await applyLoginShellPath(env, "darwin", (file, args, options, callback) => {
      calls.push({ file, args, timeout: options.timeout });
      callback(null, `noise${PATH_START}/opt/homebrew/bin:/usr/bin${PATH_END}`);
    });
    assert.ok(changed);
    assert.equal(env.PATH, "/opt/homebrew/bin:/usr/bin");
    assert.deepEqual([calls[0].file, calls[0].args[0], calls[0].timeout], ["/bin/zsh", "-ilc", 5000]);
    assert.ok(calls[0].args[1].includes(PATH_START) && calls[0].args[1].includes(PATH_END));

    const failing: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };
    assert.equal(await applyLoginShellPath(failing, "linux", (_f, _a, _o, callback) => callback(new Error("timeout"), "")), false);
    assert.equal(failing.PATH, "/usr/bin");
    assert.equal(await applyLoginShellPath({ PATH: "/x" }, "linux", () => assert.fail("no SHELL, no call")), false);
  });
  it("the real command prints both sentinels (a shell reads $PATH__X as one name)", { skip: process.platform === "win32" }, async () => {
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
    let raw = "";
    await applyLoginShellPath(env, process.platform, (file, args, options, callback) => {
      execFile(file, args, options, (error, stdout) => {
        raw = String(stdout);
        callback(error, String(stdout));
      });
      return undefined;
    });
    assert.ok(parseShellPath(raw), `no PATH parsed from ${JSON.stringify(raw)}`);
  });
  for (const shellPath of ["/bin/sh", "/bin/bash", "/usr/bin/zsh", "/usr/bin/fish"]) {
    it(`the real command parses under ${shellPath} (skipped when not installed)`, { skip: process.platform === "win32" || !fs.existsSync(shellPath) }, async () => {
      const env: NodeJS.ProcessEnv = { SHELL: shellPath, PATH: "/usr/bin:/bin" };
      let raw = "";
      await applyLoginShellPath(env, process.platform, (file, args, options, callback) => {
        execFile(file, args, options, (error, stdout) => {
          raw = String(stdout);
          callback(error, String(stdout));
        });
        return undefined;
      });
      assert.ok(parseShellPath(raw), `no PATH parsed from ${JSON.stringify(raw)}`);
    });
  }
  it("does nothing on Windows", async () => {
    const env: NodeJS.ProcessEnv = { SHELL: "bash", PATH: "C:\\x" };
    assert.equal(await applyLoginShellPath(env, "win32", () => assert.fail("must not run")), false);
    assert.equal(env.PATH, "C:\\x");
  });
});

function fakeHost(id: string, folder: string | undefined, settings: { user: Record<string, unknown>; workspace: Record<string, unknown> } = { user: {}, workspace: {} }) {
  const hostEvents: Array<[string, unknown]> = [];
  const shellEvents: Array<[string, unknown]> = [];
  const link: HostLink = { id, folder, notify: (name, params) => void hostEvents.push([name, params]), readSettings: () => settings, notifyShell: (name, params) => void shellEvents.push([name, params]) };
  return { link, hostEvents, shellEvents, settings };
}

describe("fan-out between windows", () => {
  it("sends a globalState change to every other host, never to the one that made it, never workspace state", () => {
    const hub = new HostHub();
    const a = fakeHost("a", "/a");
    const b = fakeHost("b", "/b");
    const c = fakeHost("c", undefined);
    [a, b, c].forEach((host) => hub.add(host.link));
    hub.stateChanged("a", "global", "k", { v: 1 });
    hub.stateChanged("a", "workspace", "w", 1);
    assert.deepEqual(a.hostEvents, []);
    assert.deepEqual(b.hostEvents, [["state.changed", { scope: "global", key: "k", value: { v: 1 } }]]);
    assert.deepEqual(c.hostEvents, b.hostEvents);
  });

  it("tells the other hosts about a secret change", () => {
    const hub = new HostHub();
    const a = fakeHost("a", "/a");
    const b = fakeHost("b", "/b");
    [a, b].forEach((host) => hub.add(host.link));
    hub.secretsChanged("b", "claude.token");
    assert.deepEqual(a.hostEvents, [["secrets.changed", { key: "claude.token" }]]);
    assert.deepEqual(b.hostEvents, []);
  });

  it("pushes the settings each window sees to the other hosts, and the flat view to every page", () => {
    const hub = new HostHub();
    const a = fakeHost("a", "/a", { user: { "argus.x": true }, workspace: { "argus.y": 1 } });
    const b = fakeHost("b", "/b", { user: { "argus.x": true }, workspace: { "argus.y": 2 } });
    [a, b].forEach((host) => hub.add(host.link));
    hub.settingsChanged("a", "user");
    assert.deepEqual(a.hostEvents, []);
    assert.deepEqual(b.hostEvents, [["settings.changed", { user: { "argus.x": true }, workspace: { "argus.y": 2 } }]]);
    assert.deepEqual(a.shellEvents, [["settings.changed", { settings: { "argus.x": true, "argus.y": 1 } }]]);
    assert.deepEqual(b.shellEvents, [["settings.changed", { settings: { "argus.x": true, "argus.y": 2 } }]]);
  });

  it("keeps a workspace setting inside its own window", () => {
    const hub = new HostHub();
    const a = fakeHost("a", "/a");
    const b = fakeHost("b", "/b");
    [a, b].forEach((host) => hub.add(host.link));
    hub.settingsChanged("a", "workspace");
    assert.deepEqual(b.hostEvents, []);
    assert.deepEqual(b.shellEvents, []);
    assert.equal(a.shellEvents.length, 1);
  });

  it("an app-made change (settings import) reaches every host; a removed window gets nothing", () => {
    const hub = new HostHub();
    const a = fakeHost("a", "/a");
    const b = fakeHost("b", "/b");
    hub.add(a.link);
    const remove = hub.add(b.link);
    hub.settingsChanged("app", "user");
    assert.equal(a.hostEvents.length, 1);
    assert.equal(b.hostEvents.length, 1);
    remove();
    hub.stateChanged("app", "global", "k", 1);
    assert.equal(b.hostEvents.length, 1);
    assert.equal(hub.size, 1);
  });
});

describe("recent folders and window bounds", () => {
  it("persists the list and survives a damaged file", () => {
    const dir = temp();
    const recent = new RecentFolders(path.join(dir, "recent.json"));
    assert.deepEqual(recent.list(), []);
    recent.add("/one");
    recent.add("/two");
    assert.deepEqual(recent.list(), [path.resolve("/two"), path.resolve("/one")]);
    fs.writeFileSync(path.join(dir, "recent.json"), "{nope");
    assert.deepEqual(recent.list(), []);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("saves bounds per folder key and rejects nonsense", () => {
    const dir = temp();
    const store = new BoundsStore(path.join(dir, "b.json"));
    store.save("k1", { x: 10, y: 20, width: 900, height: 700, maximized: true });
    store.save("k2", { width: 800, height: 600 });
    assert.deepEqual(store.load("k1"), { x: 10, y: 20, width: 900, height: 700, maximized: true });
    assert.deepEqual(store.load("k2"), { width: 800, height: 600 });
    assert.equal(store.load("missing"), undefined);
    assert.equal(parseBounds({ width: 10, height: 10 }), undefined);
    assert.equal(parseBounds({ width: "x", height: 500 }), undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("drops the position when no screen shows the window any more", () => {
    const screens = [{ x: 0, y: 0, width: 1920, height: 1080 }];
    assert.deepEqual(fitBounds({ x: 100, y: 100, width: 800, height: 600 }, screens), { x: 100, y: 100, width: 800, height: 600 });
    assert.deepEqual(fitBounds({ x: 3000, y: 100, width: 800, height: 600 }, screens), { width: 800, height: 600 });
    assert.deepEqual(fitBounds({ x: 100, y: 5000, width: 800, height: 600 }, screens), { width: 800, height: 600 });
    assert.deepEqual(fitBounds({ width: 800, height: 600 }, screens), { width: 800, height: 600 });
  });
});

describe("settings import from VS Code", () => {
  it("lists the user settings.json of Code and Insiders per platform", () => {
    assert.deepEqual(vscodeSettingsPaths({ platform: "win32", home: "C:\\Users\\a", appData: "C:\\Users\\a\\AppData\\Roaming" }), ["C:\\Users\\a\\AppData\\Roaming\\Code\\User\\settings.json", "C:\\Users\\a\\AppData\\Roaming\\Code - Insiders\\User\\settings.json"]);
    assert.deepEqual(vscodeSettingsPaths({ platform: "darwin", home: "/Users/a" }), ["/Users/a/Library/Application Support/Code/User/settings.json", "/Users/a/Library/Application Support/Code - Insiders/User/settings.json"]);
    assert.deepEqual(vscodeSettingsPaths({ platform: "linux", home: "/home/a" })[0], "/home/a/.config/Code/User/settings.json");
    assert.deepEqual(vscodeSettingsPaths({ platform: "linux", home: "/home/a", xdgConfigHome: "/x" })[0], "/x/Code/User/settings.json");
  });
  it("keeps only argus.* keys and reads JSONC", () => {
    const text = `{\n  // my editor\n  "editor.fontSize": 14,\n  "argus.usage.enabled": false, /* c */\n  "argus.chat.model": "opus",\n}\n`;
    assert.deepEqual(argusSettingsFrom(text), { "argus.usage.enabled": false, "argus.chat.model": "opus" });
    assert.deepEqual(argusSettingsFrom("{broken"), {});
  });
  it("lets the first file win a key", () => {
    assert.deepEqual(mergeImports([`{"argus.a": 1}`, `{"argus.a": 2, "argus.b": 3}`]), { "argus.a": 1, "argus.b": 3 });
  });
});

describe("log files", () => {
  it("moves a channel's file to .log.1 at the size cap and starts again", () => {
    const dir = temp();
    const logs = new LogFiles(dir, 100);
    logs.append("Argus Desktop", "a".repeat(60));
    logs.append("Argus Desktop", "b".repeat(60));
    assert.equal(fs.readFileSync(path.join(dir, "Argus-Desktop.log.1"), "utf8"), "a".repeat(60));
    assert.equal(fs.readFileSync(path.join(dir, "Argus-Desktop.log"), "utf8"), "b".repeat(60));
    logs.append("Argus Desktop", "c".repeat(60));
    assert.equal(fs.readFileSync(path.join(dir, "Argus-Desktop.log.1"), "utf8"), "b".repeat(60));
    assert.ok(logs.snapshot()["Argus Desktop"].endsWith("c".repeat(60)), "the Logs tab keeps the tail");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("counts what an earlier run already wrote", () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, "x.log"), "z".repeat(90));
    new LogFiles(dir, 100).append("x", "q".repeat(20));
    assert.equal(fs.readFileSync(path.join(dir, "x.log.1"), "utf8"), "z".repeat(90));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("desktop-only commands", () => {
  const desktop = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "..", "desktop", "package.desktop.json"), "utf8"));
  it("adds Open Folder and Open Recent to the merged package", () => {
    assert.deepEqual(desktopCommands(desktop).map((command) => command.command), ["argus.desktop.openFolder", "argus.desktop.openFile", "argus.desktop.quickOpen", "argus.desktop.newTerminal", "argus.desktop.toggleTerminal", "argus.desktop.killTerminal", "argus.desktop.clearTerminal", "argus.desktop.maximizeTerminal", "argus.desktop.openRecent", "argus.desktop.folderMenu", "argus.desktop.openWorkspace", "argus.desktop.addFolder", "argus.desktop.removeFolder", "argus.desktop.saveWorkspaceAs", "argus.desktop.closeFolder", "argus.desktop.revealFolder", "argus.desktop.clearRecent", "argus.desktop.showWelcome", "argus.desktop.selectTheme"]);
    const merged = mergeDesktopPackage({ contributes: { commands: [{ command: "argus.x" }] } } as { contributes: { configuration?: unknown; commands?: unknown } }, desktop, "linux");
    assert.deepEqual((merged.contributes.commands as Array<{ command: string }>).map((command) => command.command), ["argus.x", "argus.desktop.openFolder", "argus.desktop.openFile", "argus.desktop.quickOpen", "argus.desktop.newTerminal", "argus.desktop.toggleTerminal", "argus.desktop.killTerminal", "argus.desktop.clearTerminal", "argus.desktop.maximizeTerminal", "argus.desktop.openRecent", "argus.desktop.folderMenu", "argus.desktop.openWorkspace", "argus.desktop.addFolder", "argus.desktop.removeFolder", "argus.desktop.saveWorkspaceAs", "argus.desktop.closeFolder", "argus.desktop.revealFolder", "argus.desktop.clearRecent", "argus.desktop.showWelcome", "argus.desktop.selectTheme"]);
  });
});

describe("command line of a second launch", () => {
  it("finds --folder after the switches Electron moves in front of the app path", () => {
    const argv = ["electron.exe", "--folder", "--allow-file-access-from-files", "--secure-schemes=argus-shell", "out/desktop/main.js", "C:\work3"];
    assert.equal(parseArgs(argv.slice(1), "/cwd").folder, path.resolve("/cwd", "C:\work3"));
    assert.equal(parseArgs(["--folder=/x"], "/").folder, path.resolve("/x"));
    assert.equal(parseArgs(["main.js", "argus://new-agent"], "/").folder, undefined);
  });
});
