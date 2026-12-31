// Shared set-up for the desktop tests that start the real Electron app (smoke.mjs, commands.mjs): a throwaway
// HOME / USERPROFILE / APPDATA, a private chat daemon socket and Electron userData folder, fixture sessions made by
// the real hook, an overall deadline, and cleanup that stops the daemon this run started.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { folderKey } from "../../desktop/shared/argusUri.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { _electron as electron } from "playwright";

// Closes the app without ever hanging: quitting asks about unsaved tabs, so answer "Don't Save" to any dialog,
// and if the app still has not exited after 15 s, kill its whole process tree.
async function closeApp(app) {
  if (!app) return;
  let pid;
  try {
    pid = app.process().pid;
  } catch {
    return; // the app never launched, so there is nothing to stop
  }
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      dialog.showMessageBoxSync = () => 1;
    })
    .catch(() => {});
  let timer;
  const timedOut = Symbol("timeout");
  const result = await Promise.race([
    app.close().then(() => "closed", () => "closed"),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(timedOut), 15000);
    }),
  ]);
  clearTimeout(timer);
  if (result === timedOut) {
    console.error(`app.close() did not finish in 15s; killing process tree ${pid}`);
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
}

export const root = path.resolve(import.meta.dirname, "..", "..");

// Local macOS runs stay out of the way of whoever is using the machine; ARGUS_TEST_BACKGROUND=0 shows the windows.
export const background = process.platform === "darwin" && !process.env.CI && process.env.ARGUS_TEST_BACKGROUND !== "0" ? ["-r", path.join(import.meta.dirname, "background.cjs")] : [];

export function createSandbox(name, { titles, stopLast = false, deadlineMs = 100000, extraSessions = [], noSettingsFile = false, vscodeSettings } = {}) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `argus-desktop-${name}-`)));
  const home = path.join(tmp, "home");
  const userData = path.join(tmp, "userData");
  const work = path.join(tmp, "work");
  // A second project folder for tests with a second window.
  const work2 = path.join(tmp, "work2");
  const socket = process.platform === "win32" ? String.raw`\\.\pipe\argus-${name}-` + process.pid : path.join(tmp, "chat.sock");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(work2, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });

  // Fixture sessions come from the real hook, so their shape is always the current one.
  const hook = (index, event, prompt, cwd = work) => {
    const result = spawnSync(process.execPath, [path.join(root, "hooks", "session-tracker.ts")], {
      input: JSON.stringify({ session_id: `00000000-0000-4000-8000-0000000000${String(index).padStart(2, "0")}`, cwd, hook_event_name: event, prompt }),
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8"
    });
    assert.equal(result.status, 0, result.stderr);
  };
  (titles ?? []).forEach((prompt, i) => hook(i, "UserPromptSubmit", prompt));
  extraSessions.forEach(({ prompt, folder }, i) => hook(50 + i, "UserPromptSubmit", prompt, folder === "work2" ? work2 : work));
  // The last session has answered: it is waiting on the user.
  if (stopLast && titles?.length) {
    hook(titles.length - 1, "Stop");
  }

  // A missed daemon stops itself 10s after the app goes away; the default keeps it for an hour.
  // A runner (CI) has no Claude Code installed, and without one the chat refuses to start. Such a machine gets a stand-in that
  // only has to exist: the scripts open and restore chats but never send a prompt. A machine that has one uses its own.
  const onPath = spawnSync(process.platform === "win32" ? "where" : "which", [process.platform === "win32" ? "claude.exe" : "claude"], { encoding: "utf8" }).status === 0;
  // The app runs on a temp HOME, so it can't find one that is only in the real ~/.local/bin: point it there.
  const local = path.join(os.homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  let claudeLine = "";
  if (!onPath && fs.existsSync(local)) {
    claudeLine = `\n  "argus.chat.claudePath": ${JSON.stringify(local)},`;
  } else if (!onPath) {
    const stub = path.join(tmp, "bin", process.platform === "win32" ? "claude.exe" : "claude");
    fs.mkdirSync(path.dirname(stub), { recursive: true });
    if (process.platform === "win32") {
      fs.copyFileSync(process.execPath, stub); // node.exe: `--version` prints a version, which is all that is asked
    } else {
      fs.writeFileSync(stub, ["#!/bin/sh", "[ \"$1\" = \"--version\" ] && echo \"2.1.0 (Claude Code)\"", "exit 0", ""].join("\n"), { mode: 0o755 });
    }
    claudeLine = `\n  "argus.chat.claudePath": ${JSON.stringify(stub)},`;
  }
  const idleSetting = `  "argus.chat.backgroundIdleMinutes": 0,${claudeLine}`;
  if (!noSettingsFile) {
    fs.writeFileSync(path.join(userData, "settings.json"), `{\n${idleSetting}\n}\n`);
  }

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
    ARGUS_DESKTOP_NO_NOTIFICATIONS: "1",
    // Never register argus:// links, login items or look for updates, whatever the build.
    ARGUS_DESKTOP_NO_OS_INTEGRATION: "1"
  };
  delete env.ELECTRON_RUN_AS_NODE;

  // VS Code's user settings, under the temp home (never the real one), for the settings import.
  if (vscodeSettings !== undefined) {
    const base = process.platform === "win32" ? env.APPDATA : process.platform === "darwin" ? path.join(home, "Library", "Application Support") : env.XDG_CONFIG_HOME;
    fs.mkdirSync(path.join(base, "Code", "User"), { recursive: true });
    fs.writeFileSync(path.join(base, "Code", "User", "settings.json"), vscodeSettings);
  }

  const problems = [];
  const sandbox = {
    tmp,
    home,
    userData,
    work,
    work2,
    env,
    problems,
    idleSetting,
    app: undefined,
    // `packaged`: the executable of an unpacked build (dist/win-unpacked/...), started instead of the development app.
    async launch(extraArgs = ["--folder", work], { packaged } = {}) {
      sandbox.app = packaged
        ? await electron.launch({ executablePath: packaged, args: extraArgs, cwd: sandbox.tmp, env, timeout: 60000 })
        : await electron.launch({ executablePath: createRequire(import.meta.url)("electron"), args: [...background, "out/desktop/main.js", ...extraArgs], cwd: root, env, timeout: 40000 });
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
        await closeApp(sandbox.app);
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

// The Argus Desktop log of the window on `folder` (or the first window's): logs/<window key>/Argus-Desktop.log.
export function windowLog(userData, folder) {
  const root = path.join(userData, "logs");
  const dirs = fs.existsSync(root) ? fs.readdirSync(root) : [];
  const key = folder ? createHash("sha256").update(folderKey(folder)).digest("hex").slice(0, 16) : dirs[0];
  const file = path.join(root, key ?? "none", "Argus-Desktop.log");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

export const mod = process.platform === "darwin" ? "Meta" : "Control";

// A shortcut as the operating system delivers it. Playwright's own keyboard goes straight to the page and skips
// Electron's before-input-event, which is where the app catches shortcuts pressed inside a webview frame.
export async function shortcut(app, key, modifiers) {
  await app.evaluate(({ BrowserWindow }, [keyCode, mods]) => {
    const contents = (BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]).webContents;
    contents.sendInputEvent({ type: "keyDown", keyCode, modifiers: mods });
    contents.sendInputEvent({ type: "keyUp", keyCode, modifiers: mods });
  }, [key, modifiers.map((entry) => (entry === "Meta" ? "meta" : entry.toLowerCase()))]);
}
