// The parts of the Electron main process and window that need no Electron: what the webview protocol serves,
// the files main owns (state, settings, secrets, logs), the command line and the theme variables.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { describe, it } from "node:test";
import { StateFile } from "../desktop/main/jsonFile.ts";
import { LogFiles, logFileName } from "../desktop/main/logFiles.ts";
import { parseArgs } from "../desktop/main/options.ts";
import { SecretStore } from "../desktop/main/secretStore.ts";
import { parseJsonc, SettingsStore } from "../desktop/main/settingsStore.ts";
import { bootstrapScript, injectBootstrap, serveShellRequest, serveWebviewRequest } from "../desktop/main/webviewProtocol.ts";
import type { PanelEntry } from "../desktop/main/webviewProtocol.ts";
import { defaultTheme, themeVariables, THEME_VARIABLE_NAMES } from "../desktop/shared/theme.ts";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "argus-main-test-"));
// Objects made inside vm contexts have another realm's prototypes.
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const root = path.resolve(import.meta.dirname, "..");

describe("webview page", () => {
  const page = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>x</title></head><body></body></html>`;
  const options = { id: "panel-1", seq: 3, theme: defaultTheme("dark") };

  it("puts the start-up script first in <head>, before the CSP meta", () => {
    const html = injectBootstrap(page, options);
    const script = html.indexOf("<script>");
    assert.ok(script > html.indexOf("<head>"));
    assert.ok(script < html.indexOf("Content-Security-Policy"));
    assert.ok(script < html.indexOf('<meta charset="UTF-8">'), "even before the charset meta");
    assert.equal(html.match(/<script>/g)?.length, 1);
    assert.ok(html.includes("acquireVsCodeApi"));
  });

  it("copes with a head that has attributes, with no head, and with a bare fragment", () => {
    assert.ok(injectBootstrap('<html lang="en"><head data-x="1"><meta></head></html>', options).indexOf("<script>") < 40 + 'data-x="1"'.length + 20);
    const noHead = injectBootstrap("<html><body>hi</body></html>", options);
    assert.ok(noHead.indexOf("<head><script>") > 0 && noHead.indexOf("</head>") < noHead.indexOf("<body>"));
    assert.ok(injectBootstrap("<p>hi</p>", options).startsWith("<script>"));
  });

  it("cannot be closed early by the data inside the script", () => {
    const script = bootstrapScript({ ...options, id: "</script><b>" });
    assert.ok(!script.includes("</script>"));
  });

  it("defines acquireVsCodeApi over parent.postMessage, once, and reports loading", () => {
    const sent: any[] = [];
    const listeners: Record<string, Array<(event: any) => void>> = {};
    const parent = { postMessage: (message: unknown) => sent.push(message) };
    const classes = new Set<string>();
    const style: Record<string, string> = {};
    const window: any = {
      parent,
      addEventListener: (name: string, listener: (event: any) => void) => (listeners[name] ??= []).push(listener),
      dispatchEvent: (event: any) => (listeners.message ?? []).slice(1).forEach((listener) => listener(event))
    };
    const context = {
      window,
      document: { documentElement: { style: { setProperty: (name: string, value: string) => (style[name] = value) }, classList: { add: (name: string) => classes.add(name), remove: (...names: string[]) => names.forEach((name) => classes.delete(name)) } }, body: undefined, addEventListener() {} },
      sessionStorage: { getItem: () => null, setItem() {} },
      MessageEvent: class { data: unknown; constructor(_type: string, init: { data: unknown }) { this.data = init.data; } }
    };
    vm.runInNewContext(bootstrapScript(options), { ...context, ...{ window } });
    assert.equal(style["--vscode-editor-background"], themeVariables("dark")["--vscode-editor-background"]);
    assert.ok(classes.has("vscode-dark"));
    const api = window.acquireVsCodeApi();
    api.postMessage({ hello: 1 });
    api.setState({ a: 2 });
    assert.deepEqual(plain(api.getState()), { a: 2 });
    assert.throws(() => window.acquireVsCodeApi(), /already been acquired/);
    assert.deepEqual(plain(sent[0]), { argusWebview: true, id: "panel-1", kind: "message", message: { hello: 1 } });
    assert.equal(sent[1].kind, "state");
    // Host messages arrive as ordinary message events, and the wrapper is hidden from the page.
    const pageSaw: unknown[] = [];
    window.addEventListener("message", (event: { data: unknown }) => pageSaw.push(event.data));
    let stopped = false;
    listeners.message[0]({ source: parent, data: { argusHost: true, kind: "message", message: { type: "ping" } }, stopImmediatePropagation: () => (stopped = true) });
    assert.ok(stopped);
    assert.deepEqual(plain(pageSaw), [{ type: "ping" }]);
    // A message from anywhere but the shell is ignored.
    listeners.message[0]({ source: {}, data: { argusHost: true, kind: "message", message: 1 }, stopImmediatePropagation: () => assert.fail("must not touch it") });
    listeners.load[0]({});
    assert.deepEqual(plain(sent[sent.length - 1]), { argusWebview: true, id: "panel-1", kind: "loaded", seq: 3 });
  });
});

describe("webview protocol", () => {
  const dir = temp();
  const media = path.join(dir, "media");
  const secret = path.join(dir, "secret");
  fs.mkdirSync(media);
  fs.mkdirSync(secret);
  fs.writeFileSync(path.join(media, "a.js"), "console.log(1)");
  fs.writeFileSync(path.join(media, "b b.css"), "body{}");
  fs.writeFileSync(path.join(secret, "key.txt"), "private");
  const entry: PanelEntry = { html: "<html><head></head><body>hi</body></html>", seq: 2, roots: [media] };
  const lookup = { panel: (id: string) => (id === "panel-1" ? entry : undefined), theme: () => defaultTheme("light") };
  // /file plus the file's URI path, as toWebviewUri builds it: that path starts with one slash on every system.
  const url = (file: string) => `argus-webview://panel-1/file/${encodeURIComponent(file.replace(/\\/g, "/").replace(/^\//, "")).replace(/%2F/g, "/")}`;

  it("serves the page with the start-up script", () => {
    const served = serveWebviewRequest("argus-webview://panel-1/?seq=2", lookup);
    assert.equal(served.status, 200);
    assert.match(served.contentType, /text\/html/);
    assert.match(String(served.body), /<head><script>/);
    assert.match(String(served.body), /"kind":"light"/);
  });

  it("serves a file under a root, with its type", () => {
    const js = serveWebviewRequest(url(path.join(media, "a.js")), lookup);
    assert.equal(js.status, 200);
    assert.match(js.contentType, /javascript/);
    assert.equal(String(js.body), "console.log(1)");
    assert.equal(serveWebviewRequest(url(path.join(media, "b b.css")), lookup).status, 200);
  });

  it("refuses files outside the roots, including by .. and a sibling folder with the same prefix", () => {
    assert.equal(serveWebviewRequest(url(path.join(secret, "key.txt")), lookup).status, 403);
    const climb = `${url(media)}/../secret/key.txt`;
    assert.equal(serveWebviewRequest(climb, lookup).status, 403);
    const sibling = `${media}-evil`;
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(sibling, "x.txt"), "x");
    assert.equal(serveWebviewRequest(url(path.join(sibling, "x.txt")), lookup).status, 403);
  });

  it("refuses a link inside a root that leads outside it", (t) => {
    const link = path.join(media, "link.txt");
    try {
      fs.symlinkSync(path.join(secret, "key.txt"), link);
    } catch {
      t.skip("cannot create symlinks here");
      return;
    }
    assert.equal(serveWebviewRequest(url(link), lookup).status, 403);
  });

  it("answers 404 for an unknown panel, a missing file and a path that is not /file/", () => {
    assert.equal(serveWebviewRequest("argus-webview://panel-9/", lookup).status, 404);
    assert.equal(serveWebviewRequest(url(path.join(media, "missing.js")), lookup).status, 404);
    assert.equal(serveWebviewRequest("argus-webview://panel-1/other", lookup).status, 404);
    assert.equal(serveWebviewRequest(url(media), lookup).status, 404);
    assert.equal(serveWebviewRequest("not a url", lookup).status, 400);
  });

  it("serves the shell page only from its own folder", () => {
    fs.writeFileSync(path.join(dir, "index.html"), "<html></html>");
    assert.equal(serveShellRequest("argus-shell://app/index.html", dir).status, 200);
    assert.equal(serveShellRequest("argus-shell://app/", dir).status, 200);
    assert.equal(serveShellRequest("argus-shell://app/..%2Fsecret%2Fkey.txt", media).status, 403);
    assert.equal(serveShellRequest("argus-shell://app/nope.js", dir).status, 404);
  });
});

describe("settings files", () => {
  it("reads user settings and only argus.* keys of the workspace file, with comments", () => {
    const dir = temp();
    const folder = path.join(dir, "proj");
    fs.mkdirSync(path.join(folder, ".vscode"), { recursive: true });
    fs.writeFileSync(path.join(folder, ".vscode", "settings.json"), `{\n  // note\n  "editor.tabSize": 2, /* c */\n  "argus.usage.enabled": false,\n  "argus.url": "http://x//y",\n}\n`);
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ "argus.chat.model": "opus" }));
    const store = new SettingsStore(path.join(dir, "settings.json"), folder);
    assert.deepEqual(store.read(), { user: { "argus.chat.model": "opus" }, workspace: { "argus.usage.enabled": false, "argus.url": "http://x//y" } });
  });

  it("updates the user scope, removes on undefined, and creates the file", () => {
    const dir = temp();
    const store = new SettingsStore(path.join(dir, "sub", "settings.json"));
    assert.deepEqual(store.update("user", "argus.a", 1).user, { "argus.a": 1 });
    assert.deepEqual(store.update("user", "argus.b", { x: true }).user, { "argus.a": 1, "argus.b": { x: true } });
    assert.deepEqual(store.update("user", "argus.a", undefined).user, { "argus.b": { x: true } });
  });

  it("writes workspace settings into .vscode/settings.json and keeps other keys", () => {
    const dir = temp();
    const folder = path.join(dir, "proj");
    fs.mkdirSync(path.join(folder, ".vscode"), { recursive: true });
    const file = path.join(folder, ".vscode", "settings.json");
    fs.writeFileSync(file, JSON.stringify({ "editor.tabSize": 2 }));
    const store = new SettingsStore(path.join(dir, "settings.json"), folder);
    store.update("workspace", "argus.a", true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { "editor.tabSize": 2, "argus.a": true });
  });

  it("changes one workspace key and keeps the comments, or refuses when no folder is open", () => {
    const dir = temp();
    const folder = path.join(dir, "proj");
    fs.mkdirSync(path.join(folder, ".vscode"), { recursive: true });
    const file = path.join(folder, ".vscode", "settings.json");
    const text = `{\n  // keep me\n  "a": 1\n}\n`;
    fs.writeFileSync(file, text);
    const store = new SettingsStore(path.join(dir, "settings.json"), folder);
    store.update("workspace", "argus.a", 1);
    assert.equal(fs.readFileSync(file, "utf8"), `{
  // keep me
  "a": 1,
  "argus.a": 1
}
`);
    assert.throws(() => new SettingsStore(path.join(dir, "s.json")).update("workspace", "argus.a", 1), /no folder/);
  });

  it("keeps the last good workspace settings when the workspace file is broken", () => {
    const dir = temp();
    const folder = path.join(dir, "proj");
    fs.mkdirSync(path.join(folder, ".vscode"), { recursive: true });
    const file = path.join(folder, ".vscode", "settings.json");
    fs.writeFileSync(file, '{ "argus.chat.askForFolder": true }');
    const store = new SettingsStore(path.join(dir, "settings.json"), folder);
    assert.deepEqual(store.readIfValid()?.workspace, { "argus.chat.askForFolder": true });
    fs.writeFileSync(file, '{ "argus.chat.askForFolder": true,, ');
    assert.equal(store.readIfValid(), undefined);
    assert.throws(() => store.update("workspace", "argus.a", 1), /could not be read/);
  });

  it("reads a user settings.json with comments, edits one key in it, and will not reset it when it is broken", () => {
    const dir = temp();
    const file = path.join(dir, "settings.json");
    const text = `{
  // my note
  "argus.a": true,
}
`;
    fs.writeFileSync(file, text);
    const store = new SettingsStore(file);
    assert.deepEqual(store.readIfValid(), { user: { "argus.a": true }, workspace: {} });
    store.update("user", "argus.b", "a/*b*/ file:///x");
    assert.deepEqual(store.readIfValid()?.user, { "argus.a": true, "argus.b": "a/*b*/ file:///x" });
    assert.ok(fs.readFileSync(file, "utf8").includes("// my note"));
    store.update("user", "argus.b", undefined);
    assert.equal(fs.readFileSync(file, "utf8"), text);
    fs.writeFileSync(file, "{ nope");
    assert.equal(store.readIfValid(), undefined);
    assert.throws(() => store.update("user", "argus.b", 1), /could not be read/);
    assert.equal(fs.readFileSync(file, "utf8"), "{ nope");
  });

  it("parses JSONC", () => {
    assert.deepEqual(parseJsonc('{"a": "x // not a comment", /* y */ "b": [1,],}'), { a: "x // not a comment", b: [1] });
    assert.equal(parseJsonc("[1]"), undefined);
    assert.equal(parseJsonc("{oops"), undefined);
  });
});

describe("state, secrets, logs, arguments", () => {
  it("StateFile persists values atomically and deletes on undefined", () => {
    const file = path.join(temp(), "state", "global.json");
    const state = new StateFile(file);
    state.update("a", { n: 1 });
    state.update("b", "x");
    state.update("b", undefined);
    assert.deepEqual(new StateFile(file).all(), { a: { n: 1 } });
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["global.json"]);
  });

  it("SecretStore keeps only encrypted values, and refuses without a keychain", () => {
    const file = path.join(temp(), "secrets.json");
    let available = true;
    const encryptor = { isAvailable: () => available, encrypt: (plain: string) => Buffer.from(plain.split("").reverse().join("")), decrypt: (buffer: Buffer) => buffer.toString().split("").reverse().join("") };
    const store = new SecretStore(file, encryptor);
    store.store("token", "hunter2");
    assert.ok(!fs.readFileSync(file, "utf8").includes("hunter2"));
    assert.equal(store.get("token"), "hunter2");
    assert.equal(store.get("other"), undefined);
    store.delete("token");
    assert.equal(store.get("token"), undefined);
    available = false;
    assert.throws(() => store.store("a", "b"), /no keychain/);
  });

  it("LogFiles appends to a file per channel and keeps the tail for the Logs tab", () => {
    const dir = path.join(temp(), "logs");
    const logs = new LogFiles(dir);
    logs.append("Argus", "one\n");
    logs.append("Argus", "two\n");
    logs.append("Argus/Chat: x", "c\n");
    assert.equal(fs.readFileSync(path.join(dir, "Argus.log"), "utf8"), "one\ntwo\n");
    assert.equal(logFileName("Argus/Chat: x"), "Argus-Chat-x.log");
    logs.replace("Argus", "fresh");
    assert.equal(fs.readFileSync(path.join(dir, "Argus.log"), "utf8"), "fresh");
    assert.deepEqual(logs.snapshot(), { Argus: "fresh", "Argus/Chat: x": "c\n" });
    logs.append("big", "x".repeat(300_000));
    assert.equal(logs.snapshot().big.length, 200_000);
  });

  it("parseArgs reads --folder in both forms", () => {
    assert.equal(parseArgs(["--folder", "/tmp/a"], "/").folder, path.resolve("/tmp/a"));
    assert.equal(parseArgs(["--folder=/tmp/b"], "/").folder, path.resolve("/tmp/b"));
    assert.equal(parseArgs(["--folder"], "/").folder, undefined);
    assert.equal(parseArgs(["--folder", "--other"], "/").folder, undefined);
    assert.deepEqual(parseArgs([]), {});
  });
});

describe("theme", () => {
  const used = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["node_modules", "out", "src-snapshots"].includes(entry.name)) walk(full);
      } else if (/\.(css|js|ts|tsx|html)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        for (const match of fs.readFileSync(full, "utf8").matchAll(/--vscode-[a-zA-Z0-9-]+/g)) used.add(match[0]);
      }
    }
  };
  for (const dir of ["media", path.join("chat", "webview"), "plugins"]) {
    walk(path.join(root, dir));
  }

  it("defines every --vscode-* variable the pages use, in both themes", () => {
    assert.ok(used.size >= 40, `found ${used.size} variables in media/, chat/webview and plugins/`);
    for (const kind of ["dark", "light"] as const) {
      const defined = themeVariables(kind);
      const missing = [...used].filter((name) => !(name in defined));
      assert.deepEqual(missing, [], `${kind} theme lacks ${missing.join(", ")}`);
    }
    assert.deepEqual(Object.keys(themeVariables("light")).sort(), [...THEME_VARIABLE_NAMES].sort());
  });
});
