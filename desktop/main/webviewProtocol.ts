// What argus-webview://<panel-id>/ serves, without any Electron: the panel's page with the start-up script
// inserted, and files under the panel's localResourceRoots. protocols.ts wires this to Electron.
import fs from "node:fs";
import path from "node:path";
import { fileForWebviewPath, isInsideRoots } from "../shim/webviewUri.ts";
import { themeVariables } from "../shared/theme.ts";
import type { ThemeKind } from "../shared/theme.ts";

export interface PanelEntry {
  html: string;
  seq: number;
  roots: string[];
  // The webview's latest setState value; the page starts with it when the window page was reloaded (a crash).
  state?: unknown;
}

export interface ServedResponse {
  status: number;
  contentType: string;
  body: Buffer | string;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8"
};

export function mimeFor(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

// JSON inside a <script>: "</" and the line separators must not end it early.
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

// Defines acquireVsCodeApi (postMessage / getState / setState) over window.parent.postMessage, delivers the
// shell's messages to the page as ordinary window "message" events, applies the theme, and tells the shell when
// the page has loaded. Plain ES5-ish JavaScript: it is inserted before the page's own CSP <meta>, so it needs no
// nonce.
export function bootstrapScript(options: { id: string; seq: number; theme: ThemeKind; state?: unknown }): string {
  const config = safeJson({ id: options.id, seq: options.seq, kind: options.theme, vars: themeVariables(options.theme), state: options.state });
  return `(function () {
  var config = ${config};
  var parentWindow = window.parent;
  function send(kind, extra) {
    var message = { argusWebview: true, id: config.id, kind: kind };
    for (var key in extra) { message[key] = extra[key]; }
    parentWindow.postMessage(message, "*");
  }
  function applyTheme(kind, vars) {
    var root = document.documentElement;
    for (var name in vars) { root.style.setProperty(name, vars[name]); }
    root.classList.remove("vscode-dark", "vscode-light");
    root.classList.add(kind === "light" ? "vscode-light" : "vscode-dark");
    root.style.colorScheme = kind === "light" ? "light" : "dark";
    if (document.body) {
      document.body.classList.remove("vscode-dark", "vscode-light");
      document.body.classList.add(kind === "light" ? "vscode-light" : "vscode-dark");
    }
  }
  applyTheme(config.kind, config.vars);
  document.addEventListener("DOMContentLoaded", function () { applyTheme(config.kind, config.vars); });
  var stateKey = "argus.webviewState";
  var state = config.state;
  try { var saved = sessionStorage.getItem(stateKey); if (saved) { state = JSON.parse(saved); } } catch (e) {}
  var acquired = false;
  window.acquireVsCodeApi = function () {
    if (acquired) { throw new Error("An instance of the VS Code API has already been acquired"); }
    acquired = true;
    return Object.freeze({
      postMessage: function (message) { send("message", { message: message }); },
      getState: function () { return state; },
      setState: function (next) {
        state = next;
        try { sessionStorage.setItem(stateKey, JSON.stringify(next)); } catch (e) {}
        send("state", { state: next });
        return next;
      }
    });
  };
  window.addEventListener("message", function (event) {
    if (event.source !== parentWindow) { return; }
    var data = event.data;
    if (!data || data.argusHost !== true) { return; }
    event.stopImmediatePropagation();
    if (data.kind === "theme") {
      applyTheme(data.theme, data.vars);
    } else if (data.kind === "message") {
      window.dispatchEvent(new MessageEvent("message", { data: data.message }));
    }
  });
  // Right-click: data-vscode-context of the element and its ancestors, merged (the nearest wins), goes to the shell,
  // which shows the webview/context menu and the editing items.
  document.addEventListener("contextmenu", function (event) {
    var chain = [];
    for (var node = event.target; node && node.nodeType === 1; node = node.parentElement) { chain.unshift(node); }
    var context = {};
    chain.forEach(function (element) {
      var raw = element.getAttribute("data-vscode-context");
      if (!raw) { return; }
      try {
        var parsed = JSON.parse(raw);
        for (var key in parsed) { context[key] = parsed[key]; }
      } catch (e) {}
    });
    var target = event.target;
    var editable = !!target && (target.isContentEditable || /^(input|textarea)$/i.test(target.tagName || ""));
    event.preventDefault();
    var x = event.clientX, y = event.clientY;
    // After the page's own handlers (a chat selects a link it was right-clicked on, so Copy is enabled).
    setTimeout(function () {
      var selected = false;
      try { selected = String(window.getSelection()).length > 0; } catch (e) {}
      if (!selected && target && typeof target.selectionStart === "number") { selected = target.selectionStart !== target.selectionEnd; }
      send("contextmenu", { x: x, y: y, context: context, editable: editable, selected: selected });
    }, 0);
  }, true);
  window.addEventListener("load", function () { send("loaded", { seq: config.seq }); });
})();`;
}

// The script goes first inside <head>, before any <meta http-equiv="Content-Security-Policy">: a CSP given by a
// <meta> only governs what comes after it.
export function injectBootstrap(html: string, options: { id: string; seq: number; theme: ThemeKind; state?: unknown }): string {
  const tag = `<script>${bootstrapScript(options)}</script>`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + tag + html.slice(at);
  }
  const root = /<html(\s[^>]*)?>/i.exec(html);
  if (root) {
    const at = root.index + root[0].length;
    return `${html.slice(0, at)}<head>${tag}</head>${html.slice(at)}`;
  }
  return tag + html;
}

export interface PanelLookup {
  panel(id: string): PanelEntry | undefined;
  theme(): ThemeKind;
}

// url is the full request URL, for example argus-webview://panel-ab12/file/c%3A/x/media/a.js.
export function serveWebviewRequest(url: string, lookup: PanelLookup, platform: NodeJS.Platform = process.platform): ServedResponse {
  const plain = (status: number, text: string): ServedResponse => ({ status, contentType: "text/plain; charset=utf-8", body: text });
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return plain(400, "Bad request");
  }
  const panel = lookup.panel(parsed.hostname);
  if (!panel) {
    return plain(404, "No such panel");
  }
  if (parsed.pathname === "/" || parsed.pathname === "") {
    return { status: 200, contentType: MIME[".html"], body: injectBootstrap(panel.html, { id: parsed.hostname, seq: panel.seq, theme: lookup.theme(), state: panel.state }) };
  }
  const file = fileForWebviewPath(parsed.pathname);
  if (!file) {
    return plain(404, "Not found");
  }
  if (!isInsideRoots(file, panel.roots, platform)) {
    return plain(403, "This panel may not read that file");
  }
  try {
    // A link inside a root must not lead outside it.
    const real = fs.realpathSync(file);
    const realRoots = panel.roots.map((root) => {
      try {
        return fs.realpathSync(root);
      } catch {
        return root;
      }
    });
    if (!isInsideRoots(real, realRoots, platform)) {
      return plain(403, "This panel may not read that file");
    }
    const stat = fs.statSync(real);
    if (!stat.isFile()) {
      return plain(404, "Not found");
    }
    return { status: 200, contentType: mimeFor(real), body: fs.readFileSync(real) };
  } catch {
    return plain(404, "Not found");
  }
}

// For the argus-shell:// page: files under one folder only.
export function serveShellRequest(url: string, shellDir: string, platform: NodeJS.Platform = process.platform): ServedResponse {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    return { status: 400, contentType: "text/plain", body: "Bad request" };
  }
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = path.resolve(shellDir, relative);
  if (!isInsideRoots(file, [shellDir], platform) || relative.includes("\0")) {
    return { status: 403, contentType: "text/plain", body: "Forbidden" };
  }
  try {
    return { status: 200, contentType: mimeFor(file), body: fs.readFileSync(file) };
  } catch {
    return { status: 404, contentType: "text/plain", body: "Not found" };
  }
}
