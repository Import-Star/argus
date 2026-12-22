// Shared set-up for the plugin milestone scripts (test/desktop/plugins-*.mjs). The three plugins are read-only
// sources: they are COPIED into the sandbox's temp ~/.claude/argus/plugins/<name> (the memory plugin is built into a
// temp folder first, because it ships no build output). Nothing is written, built or installed inside the other two.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { root } from "./harness.mjs";

// Where the plugins that live outside this repo are found. Override with ARGUS_TEST_TIMEKEEPER / ARGUS_TEST_DOCKER_WSL.
export const sources = {
  memory: path.join(root, "plugins", "memory"),
  timekeeper: process.env.ARGUS_TEST_TIMEKEEPER ?? path.resolve(root, "..", "hub", "apps", "argus-timekeeper"),
  "docker-wsl": process.env.ARGUS_TEST_DOCKER_WSL ?? path.join(os.homedir(), ".claude", "argus", "plugins", "docker-wsl")
};

// The reason a plugin can't be tested here, or undefined when it can.
export function missing(name) {
  const dir = sources[name];
  if (!fs.existsSync(path.join(dir, "argus-plugin.json"))) {
    return `the ${name} plugin is not at ${dir}`;
  }
  if (name !== "memory" && !fs.existsSync(path.join(dir, "out", "extension.js"))) {
    return `the ${name} plugin at ${dir} has no built out/extension.js`;
  }
  return undefined;
}

function copyDir(from, to) {
  fs.cpSync(from, to, { recursive: true, filter: (source) => !/[\\/](node_modules|\.git|test|src|types)([\\/]|$)/.test(path.relative(from, source)) });
}

// Copies plugin `name` into the sandbox home, trusts it (the trust question is a modal the test can't answer before
// the window exists) and returns its folder.
export function installPlugin(sandbox, name) {
  // The plugin must only use VS Code API the desktop shim covers.
  const check = spawnSync(process.execPath, [path.join(root, "scripts", "check-desktop-api.mjs"), "--plugin", sources[name]], { encoding: "utf8" });
  if (check.status !== 0) {
    throw new Error(`check-desktop-api failed for ${name}:
${check.stdout}${check.stderr}`);
  }
  const target = path.join(sandbox.home, ".claude", "argus", "plugins", name);
  fs.mkdirSync(target, { recursive: true });
  copyDir(sources[name], target);
  if (name === "memory") {
    const result = spawnSync(process.execPath, [path.join(root, "node_modules", "typescript", "bin", "tsc"), "-p", path.join(sources.memory, "tsconfig.json"), "--outDir", path.join(target, "out")], { encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`building the memory plugin failed:\n${result.stdout}${result.stderr}`);
    }
  }
  const stateFile = path.join(sandbox.userData, "globalState.json");
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : {};
  state["argus.plugins.trust"] = { ...state["argus.plugins.trust"], [fs.realpathSync.native(target)]: true };
  fs.writeFileSync(stateFile, JSON.stringify(state));
  return target;
}

// Sets argus.plugins.config for the sandbox (merged over what the harness wrote).
export function setPluginConfig(sandbox, config) {
  const file = path.join(sandbox.userData, "settings.json");
  // The harness writes a trailing comma after its last setting.
  const settings = JSON.parse(fs.readFileSync(file, "utf8").replace(/,\s*}/, "}"));
  settings["argus.plugins.config"] = { ...settings["argus.plugins.config"], ...config };
  fs.writeFileSync(file, JSON.stringify(settings, null, 2));
}

// A stand-in for Import Star Hub on a random local port: records what the plugin sends, answers the few routes
// timekeeper uses. Returns { url, requests, close }.
export async function startFakeHub() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      let body;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = text;
      }
      requests.push({ method: req.method, url: req.url, body, headers: req.headers });
      const json = (value, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.method === "GET" && req.url?.startsWith("/api/clients")) {
        return json([{ id: 7, name: "Fake Client Ltd" }]);
      }
      if (req.method === "GET" && req.url?.startsWith("/api/time/summary")) {
        return json([]);
      }
      if (req.method === "POST" && req.url === "/api/time/entries") {
        return json({ ok: true });
      }
      json({ error: "not found" }, 404);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)))
  };
}

// The tab strip and board helpers every plugin script wants.
export function pageHelpers(win, sandbox) {
  const board = () => win.frameLocator("iframe[data-panel]").first();
  return {
    board,
    tab: (label) => win.locator(".tabs .tab", { hasText: label }),
    async boardTab(name) {
      await win.locator(".tabs .tab", { hasText: "Control Center" }).first().click();
      await board().locator(`[data-tab="${name.toLowerCase()}"], button:has-text("${name}"), a:has-text("${name}")`).first().click();
    },
    async waitFor(check, message, timeout = 10000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (await check()) {
          return;
        }
        await win.waitForTimeout(100);
      }
      throw new Error(message);
    }
  };
}
