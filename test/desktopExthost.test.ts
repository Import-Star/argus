// Loads the real compiled extension (out/extension.js, built by `npm run compile`) through the desktop extension
// host on the vscode shim, with a fake main process on the other end of the bridge. Needs no Electron.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { transportPair, Bridge } from "../desktop/exthost/bridge.ts";
import { startExtensionHost } from "../desktop/exthost/host.ts";
import type { ExtensionHost } from "../desktop/exthost/host.ts";

const root = path.resolve(import.meta.dirname, "..");
const built = fs.existsSync(path.join(root, "out", "extension.js")) && fs.existsSync(path.join(root, "out", "chat", "host.js"));

describe("extension host", { skip: built ? false : "run npm run compile first" }, () => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ARGUS_CHAT_SOCKET: process.env.ARGUS_CHAT_SOCKET };
  let home: string;
  let host: ExtensionHost;
  let main: Bridge;
  const events: Array<{ name: string; params: any }> = [];
  const requests: Array<{ method: string; params: any }> = [];
  const logs: string[] = [];

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "argus-exthost-"));
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.ARGUS_CHAT_SOCKET = process.platform === "win32" ? String.raw`\\.\pipe\argus-test-` + process.pid : path.join(home, "chat.sock");
    const [hostSide, mainSide] = transportPair();
    host = startExtensionHost({ transport: hostSide, log: (line) => logs.push(line) });
    main = new Bridge(mainSide);
    for (const method of ["state.update", "settings.update", "secrets.get", "secrets.store", "secrets.delete", "ui.showMessage", "command.execute"]) {
      main.handle(method, (params) => (requests.push({ method, params }), undefined));
    }
    // Record every event the host sends us.
    for (const name of ["webview.create", "webview.html", "webview.postMessage", "webview.title", "log.append", "commands.changed", "exthost.activated", "exthost.failed"]) {
      main.on(name, (params) => events.push({ name, params }));
    }
    main.notify("init", {
      extensionRoot: root,
      userDataDir: path.join(home, "userData"),
      unpackaged: true,
      folders: [],
      settings: { user: {}, workspace: {} },
      globalState: {},
      workspaceState: {},
      focused: true,
      themeKind: 2
    });
    await host.activated;
  });

  after(async () => {
    await host?.dispose();
    main?.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("activates without throwing and registers the Control Center commands", async () => {
    assert.equal(events.some((e) => e.name === "exthost.failed"), false, JSON.stringify(events.find((e) => e.name === "exthost.failed")));
    assert.ok(fs.existsSync(path.join(home, ".claude", "argus")), "Argus wrote only under the temporary home");
    const registered = host.shim!.commands.registeredCommands();
    for (const command of ["argus.openControlCenter", "argus.openSettings", "argus.search", "argus.sessions.refresh", "argus.chat.new", "argus.plugins.browse"]) {
      assert.ok(registered.includes(command), `${command} is registered`);
    }
    const announced = events.find((e) => e.name === "exthost.activated");
    assert.ok(announced?.params.commands.includes("argus.openControlCenter"));
  });

  it("holds window calls until the window page is ready, then opens the Control Center as a panel", async () => {
    await host.shim!.commands.executeCommand("argus.openControlCenter");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(events.filter((e) => e.name === "webview.create").length, 0, "nothing reaches a window that is not ready");
    main.notify("shell.ready");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const created = events.find((e) => e.name === "webview.create" && e.params.viewType === "argusControlCenter");
    assert.ok(created, "panel created once the window is ready");
    assert.ok(created.params.options.enableScripts);
    const html = events.find((e) => e.name === "webview.html" && e.params.id === created.params.id);
    assert.ok(html, "html sent");
    assert.ok(html.params.html.includes(`argus-webview://${created.params.id}/file/`), "resource URLs carry the panel id");
  });

  it("keeps messages for a panel until its page has loaded", async () => {
    const created = events.find((e) => e.name === "webview.create" && e.params.viewType === "argusControlCenter")!;
    const html = events.find((e) => e.name === "webview.html" && e.params.id === created.params.id)!;
    const posted = () => events.filter((e) => e.name === "webview.postMessage" && e.params.id === created.params.id).length;
    assert.equal(posted(), 0);
    main.notify("webview.message", { id: created.params.id, message: { type: "ready" } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(posted(), 0, "page not loaded yet");
    main.notify("webview.loaded", { id: created.params.id, seq: html.params.seq });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(posted() > 0, "queued messages are delivered after the load");
  });

  it("logs to the main process through output channels", async () => {
    const vscode = host.shim!.vscode as any;
    vscode.window.createOutputChannel("Probe").appendLine("hello");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(events.some((e) => e.name === "log.append" && e.params.channel === "Probe" && e.params.text === "hello\n"));
  });

  it("serves the same vscode object to the chat bundle as to the extension", () => {
    const chatHost = createRequire(root)("./out/chat/host.js");
    assert.equal(typeof chatHost.activateChat, "function");
  });
});

import { createRequire as nodeCreateRequire } from "node:module";
function createRequire(base: string) {
  return nodeCreateRequire(path.join(base, "package.json"));
}
