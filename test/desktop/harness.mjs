// Shared set-up for the desktop tests that start the real Electron app (smoke.mjs, commands.mjs): a throwaway
// HOME / USERPROFILE / APPDATA, a private chat daemon socket and Electron userData folder, fixture sessions made by
// the real hook, an overall deadline, and cleanup that stops the daemon this run started.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { _electron as electron } from "playwright";

export const root = path.resolve(import.meta.dirname, "..", "..");

export function createSandbox(name, { titles, stopLast = false, deadlineMs = 100000 } = {}) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `argus-desktop-${name}-`)));
  const home = path.join(tmp, "home");
  const userData = path.join(tmp, "userData");
  const work = path.join(tmp, "work");
  const socket = process.platform === "win32" ? String.raw`\\.\pipe\argus-${name}-` + process.pid : path.join(tmp, "chat.sock");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });

  // Fixture sessions come from the real hook, so their shape is always the current one.
  const hook = (index, event, prompt) => {
    const result = spawnSync(process.execPath, [path.join(root, "hooks", "session-tracker.ts")], {
      input: JSON.stringify({ session_id: `00000000-0000-4000-8000-00000000000${index}`, cwd: work, hook_event_name: event, prompt }),
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8"
    });
    assert.equal(result.status, 0, result.stderr);
  };
  (titles ?? []).forEach((prompt, i) => hook(i, "UserPromptSubmit", prompt));
  // The last session has answered: it is waiting on the user.
  if (stopLast && titles?.length) {
    hook(titles.length - 1, "Stop");
  }

  // A missed daemon stops itself 10s after the app goes away; the default keeps it for an hour.
  const idleSetting = '  "argus.chat.backgroundIdleMinutes": 0,';
  fs.writeFileSync(path.join(userData, "settings.json"), `{\n${idleSetting}\n}\n`);

  // Nothing here may reach the real home, the real daemon, the OS notification centre or VS Code's settings.
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    ARGUS_CHAT_SOCKET: socket,
    ARGUS_DESKTOP_USER_DATA: userData,
    ARGUS_DESKTOP_NO_NOTIFICATIONS: "1"
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const problems = [];
  const sandbox = {
    tmp,
    home,
    userData,
    work,
    env,
    problems,
    idleSetting,
    app: undefined,
    async launch(extraArgs = ["--folder", work]) {
      sandbox.app = await electron.launch({ executablePath: createRequire(import.meta.url)("electron"), args: ["out/desktop/main.js", ...extraArgs], cwd: root, env, timeout: 40000 });
      const win = await sandbox.app.firstWindow();
      win.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
      win.on("console", (msg) => {
        if (msg.type() === "error") {
          problems.push(`console error: ${msg.text()}`);
        }
      });
      return win;
    },
    // Runs `body` under an overall deadline, then always stops Electron and the daemon and removes the folder.
    async run(body) {
      let failed = false;
      let timer;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`test exceeded ${deadlineMs}ms`)), deadlineMs);
      });
      try {
        await Promise.race([body(sandbox), deadline]);
      } catch (error) {
        failed = true;
        console.error(error);
      } finally {
        clearTimeout(timer);
        await sandbox.app?.close().catch(() => {});
        // The daemon is built to outlive the window, so stop the one on our private socket.
        const info = path.join(home, ".claude", "argus", "chat-daemon.json");
        // The daemon may still be writing its info file if we failed right after opening a chat.
        const daemonDir = path.join(home, ".claude", "argus", "daemon");
        if (!fs.existsSync(info) && fs.existsSync(daemonDir) && fs.readdirSync(daemonDir).some((f) => f.endsWith(".js"))) {
          for (let i = 0; i < 25 && !fs.existsSync(info); i++) await new Promise((r) => setTimeout(r, 200));
        }
        try {
          const pid = JSON.parse(fs.readFileSync(info, "utf8")).pid;
          if (pid) {
            process.kill(pid);
            console.log(`stopped daemon ${pid}`);
          }
        } catch (error) {
          if (error.code !== "ENOENT" || sandbox.expectDaemon !== false) {
            problems.push(`the chat daemon never wrote ${info} (${error.code ?? error.message}); the daemon was not started, or had not finished starting`);
          }
        }
        await new Promise((r) => setTimeout(r, 500));
        if (process.env.SMOKE_KEEP) {
          console.log("kept", tmp);
        } else {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      }
      if (problems.length) {
        console.error(problems.join("\n"));
      }
      process.exit(failed || problems.length ? 1 : 0);
    }
  };
  return sandbox;
}

export const mod = process.platform === "darwin" ? "Meta" : "Control";

// A shortcut as the operating system delivers it. Playwright's own keyboard goes straight to the page and skips
// Electron's before-input-event, which is where the app catches shortcuts pressed inside a webview frame.
export async function shortcut(app, key, modifiers) {
  await app.evaluate(({ BrowserWindow }, [keyCode, mods]) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    contents.sendInputEvent({ type: "keyDown", keyCode, modifiers: mods });
    contents.sendInputEvent({ type: "keyUp", keyCode, modifiers: mods });
  }, [key, modifiers.map((entry) => (entry === "Meta" ? "meta" : entry.toLowerCase()))]);
}
