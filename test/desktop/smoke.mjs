// `npm run test:desktop`: starts the real Electron app on throwaway state and checks the board and a chat tab.
// Not part of `npm test` (needs the Electron binary and a display). Run `npm run compile` first.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { _electron as electron } from "playwright";

const root = path.resolve(import.meta.dirname, "..", "..");
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "argus-desktop-smoke-")));
const home = path.join(tmp, "home");
const userData = path.join(tmp, "userData");
const work = path.join(tmp, "work");
const socket = process.platform === "win32" ? String.raw`\\.\pipe\argus-smoke-` + process.pid : path.join(tmp, "chat.sock");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(work, { recursive: true });

// Fixture sessions come from the real hook, so their shape is always the current one.
const titles = ["Fix the login bug", "Write the release notes", "Tidy the build scripts"];
titles.forEach((prompt, i) => {
  const result = spawnSync(process.execPath, [path.join(root, "hooks", "session-tracker.ts")], {
    input: JSON.stringify({ session_id: `00000000-0000-4000-8000-00000000000${i}`, cwd: work, hook_event_name: "UserPromptSubmit", prompt }),
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
});

const env = { ...process.env, HOME: home, USERPROFILE: home, ARGUS_CHAT_SOCKET: socket, ARGUS_DESKTOP_USER_DATA: userData };
delete env.ELECTRON_RUN_AS_NODE;

const problems = [];
let app;
let failed = false;
// A missed daemon stops itself 10s after the app goes away; the default keeps it for an hour.
const idleSetting = '  "argus.chat.backgroundIdleMinutes": 0,';
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), `{
${idleSetting}
}
`);
// Overall deadline, so the finally below always runs before a typical 2-5 minute tool timeout.
const deadlineMs = Number(process.env.SMOKE_DEADLINE_MS) || 100000;
let deadlineTimer;
const deadline = new Promise((_, reject) => { deadlineTimer = setTimeout(() => reject(new Error(`smoke test exceeded ${deadlineMs}ms`)), deadlineMs); });
const run = async () => {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)("electron"), args: ["out/desktop/main.js", "--folder", work], cwd: root, env, timeout: 40000 });
  const win = await app.firstWindow();
  win.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  win.on("console", (msg) => { if (msg.type() === "error") problems.push(`console error: ${msg.text()}`); });

  const board = () => win.frameLocator("iframe[data-panel]").first();
  // The Control Center opens by itself and shows the board.
  await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  for (const title of titles) {
    await board().getByText(title).first().waitFor({ timeout: 30000 });
  }
  console.log("board shows the fixture sessions");

  // Opening a folder must not create <folder>/.vscode, and a settings.json with comments must not reset the app.
  const userSettings = path.join(userData, "settings.json");
  fs.writeFileSync(userSettings, ['{', '  // my note', '  "argus.chat.askForFolder": true,', idleSetting, '}', ''].join("\n"));
  await win.waitForTimeout(1200);
  assert.ok(!fs.existsSync(path.join(work, ".vscode")), "--folder launch created .vscode in the project");
  assert.ok(fs.readFileSync(userSettings, "utf8").includes("// my note"), "settings.json was rewritten");
  console.log("no .vscode created; commented settings.json kept");

  // The other two tabs render.
  for (const tab of ["Settings", "Plugins"]) {
    await board().locator(`[data-tab="${tab.toLowerCase()}"], button:has-text("${tab}"), a:has-text("${tab}")`).first().click();
  }
  console.log("settings and plugins tabs switch");

  // No Reload / Close Window menu items that would empty or close the window.
  const accelerators = await app.evaluate(({ Menu }) => {
    const out = [];
    const walk = (items) => items.forEach((item) => { if (item.role) out.push(item.role); if (item.submenu) walk(item.submenu.items); });
    walk(Menu.getApplicationMenu()?.items ?? []);
    return out;
  });
  for (const role of ["reload", "forcereload", "close", "quit"]) {
    assert.ok(!accelerators.map((r) => r.toLowerCase()).includes(role) || role === "quit", `menu still has ${role}`);
  }
  console.log("menu has no reload or close");

  // Open a chat for the first session.
  await board().locator("button:has-text('Sessions'), [data-tab='sessions']").first().click();
  await board().locator("[data-action='open-card']").first().dispatchEvent("click");
  await win.waitForTimeout(3000);
  if (process.env.SMOKE_DEBUG) {
    console.log("active:", await win.locator(".tab.active .label").allTextContents()); console.log("toasts:", await win.locator(".toast").allTextContents()); console.log("tabs:", await win.locator(".tab .label").allTextContents(), "frames:", await win.locator("iframe[data-panel]").count());
    await win.locator(".tab", { hasText: "Logs" }).click();
    console.log(await win.locator(".logs").innerText());
  }
  await win.waitForSelector("iframe[data-panel] >> nth=1", { timeout: 30000 });
  const chat = win.frameLocator("iframe[data-panel]").nth(1);
  await chat.locator("textarea, [contenteditable='true']").first().waitFor({ timeout: 30000 });
  console.log("chat tab renders its composer");
  await win.waitForTimeout(1500);
};
try {
  await Promise.race([run(), deadline]);
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  clearTimeout(deadlineTimer);
  await app?.close().catch(() => {});
  // The daemon is built to outlive the window, so stop the one on our private socket.
  const info = path.join(home, ".claude", "argus", "chat-daemon.json");
  // The daemon may still be writing its info file if we failed right after opening the chat.
  const daemonDir = path.join(home, ".claude", "argus", "daemon");
  if (!fs.existsSync(info) && fs.existsSync(daemonDir) && fs.readdirSync(daemonDir).some((f) => f.endsWith(".js"))) {
    for (let i = 0; i < 25 && !fs.existsSync(info); i++) await new Promise((r) => setTimeout(r, 200));
  }
  try {
    const pid = JSON.parse(fs.readFileSync(info, "utf8")).pid;
    if (pid) { process.kill(pid); console.log(`stopped daemon ${pid}`); }
  } catch (error) { problems.push(`the chat daemon never wrote ${info} (${error.code ?? error.message}); the daemon was not started, or had not finished starting`); }
  await new Promise((r) => setTimeout(r, 500));
  if (process.env.SMOKE_KEEP) { console.log("kept", tmp); } else { fs.rmSync(tmp, { recursive: true, force: true }); }
}
if (problems.length) { console.error(problems.join("\n")); }
process.exit(failed || problems.length ? 1 : 0);
