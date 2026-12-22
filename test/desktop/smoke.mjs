// `npm run test:desktop`: starts the real Electron app on throwaway state and checks the board, a chat tab, the
// sidebar tree, the status bar, the command palette, the quick pick and input box, closing a tab with Ctrl+W, the tray,
// a webview right-click menu, close to tray and recovery from a crashed window page.
// Not part of `npm test` (needs the Electron binary and a display). Run `npm run compile` first.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, mod, shortcut } from "./harness.mjs";

const titles = ["Fix the login bug", "Write the release notes", "Tidy the build scripts"];
// Overall deadline, so the cleanup always runs before a typical 2-5 minute tool timeout.
const sandbox = createSandbox("smoke", { titles, stopLast: true, deadlineMs: Number(process.env.SMOKE_DEADLINE_MS) || 100000 });

await sandbox.run(async ({ userData, work, idleSetting }) => {
  const win = await sandbox.launch();
  const board = () => win.frameLocator("iframe[data-panel]").first();
  const tabLabels = () => win.locator(".tabs .tab .label").allTextContents();
  // The Control Center opens by itself and shows the board.
  await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  for (const title of titles) {
    await board().getByText(title).first().waitFor({ timeout: 30000 });
  }
  console.log("board shows the fixture sessions");

  // Opening a folder must not create <folder>/.vscode, and a settings.json with comments must not reset the app.
  const userSettings = path.join(userData, "settings.json");
  fs.writeFileSync(userSettings, ["{", "  // my note", '  "argus.chat.askForFolder": true,', '  "argus.desktop.closeToTray": true,', idleSetting, "}", ""].join("\n"));
  await win.waitForTimeout(1200);
  assert.ok(!fs.existsSync(path.join(work, ".vscode")), "--folder launch created .vscode in the project");
  assert.ok(fs.readFileSync(userSettings, "utf8").includes("// my note"), "settings.json was rewritten");
  console.log("no .vscode created; commented settings.json kept");

  // The other two tabs render.
  for (const tab of ["Settings", "Plugins"]) {
    await board().locator(`[data-tab="${tab.toLowerCase()}"], button:has-text("${tab}"), a:has-text("${tab}")`).first().click();
    if (tab === "Settings") {
      // The desktop-only setting (desktop/package.desktop.json) is merged into this tab.
      await board().locator("h2", { hasText: "Desktop" }).first().waitFor({ timeout: 10000 });
      await board().getByText("Close to tray", { exact: false }).first().waitFor({ timeout: 5000 });
    }
  }
  console.log("settings and plugins tabs switch; the desktop-only setting is listed");

  // No Reload / Close Window menu items that would empty or close the window.
  const accelerators = await sandbox.app.evaluate(({ Menu }) => {
    const out = [];
    const walk = (items) => items.forEach((item) => { if (item.role) out.push(item.role); if (item.submenu) walk(item.submenu.items); });
    walk(Menu.getApplicationMenu()?.items ?? []);
    return out;
  });
  for (const role of ["reload", "forcereload", "close", "quit"]) {
    assert.ok(!accelerators.map((r) => r.toLowerCase()).includes(role) || role === "quit", `menu still has ${role}`);
  }
  console.log("menu has no reload or close");

  // The sidebar tree shows the sessions, with the one that has answered under "Needs You".
  const pane = win.locator('.pane[data-view="argusSessions"]');
  for (const title of titles) {
    await pane.locator(".tree-row", { hasText: title }).first().waitFor({ timeout: 30000 });
  }
  console.log("sidebar tree shows the fixture sessions");

  // The status bar shows Argus's own item, with its icon, and clicking it runs its command (a quick pick).
  const attention = win.locator('.statusbar .status-item.clickable:has-text("need you")');
  await attention.waitFor({ timeout: 20000 });
  assert.ok(await attention.locator(".codicon-bell-dot").count(), "status bar item has no bell icon");
  console.log("status bar item appears");

  // The quick pick returns the picked item: clicking it opens that session's chat.
  await sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  await attention.click();
  const row = win.locator(".quick .quick-item", { hasText: titles[2] });
  await row.waitFor({ timeout: 10000 });
  await row.click();
  await win.locator(".tabs .tab .label", { hasText: titles[2] }).first().waitFor({ timeout: 20000 });
  assert.equal(await win.locator(".quick").count(), 0, "quick pick did not close");
  console.log("quick pick returned the picked session and it opened");
  // The chat tab it opened renders its composer.
  const chat = win.frameLocator("iframe.frame:not(.hidden)");
  await chat.locator("textarea, [contenteditable='true']").first().waitFor({ timeout: 30000 });
  console.log("chat tab renders its composer");

  // A shortcut pressed while a webview frame (the chat composer) has the focus still reaches the window.
  await shortcut(sandbox.app, "P", [mod, "Shift"]);
  await win.locator(".quick .quick-input").waitFor({ timeout: 5000 });
  await win.keyboard.press("Escape");
  await win.locator(".quick").waitFor({ state: "detached", timeout: 5000 });
  console.log("palette shortcut works with a webview focused");

  // The command palette runs a command through the extension host.
  await win.locator(".tabs .tab", { hasText: "Logs" }).click();
  await win.keyboard.press(`${mod}+Shift+P`);
  const input = win.locator(".quick .quick-input");
  await input.waitFor({ timeout: 5000 });
  await input.fill("keep machine awake");
  await win.locator(".quick .quick-item", { hasText: "Keep Machine Awake" }).first().waitFor();
  await win.keyboard.press("Enter");
  // That command opens a quick pick of its own (modes), which Escape closes.
  await win.locator(".quick .quick-item", { hasText: "Keep this machine awake until" }).waitFor({ timeout: 10000 });
  await win.keyboard.press("Escape");
  await win.locator(".quick").waitFor({ state: "detached", timeout: 5000 });
  console.log("palette ran a command that opened a quick pick");

  // Inline buttons on a tree row run their command with the row's element; the command asks with an input box.
  const target = pane.locator(".tree-row", { hasText: titles[0] }).first();
  await target.hover();
  await target.locator('[data-command="argus.sessions.rename"]').click();
  const box = win.locator(".quick .quick-input");
  await box.waitFor({ timeout: 10000 });
  await box.fill("Renamed by the smoke test");
  await win.keyboard.press("Enter");
  await pane.locator(".tree-row", { hasText: "Renamed by the smoke test" }).first().waitFor({ timeout: 10000 });
  console.log("inline button + input box renamed a session");

  // Ctrl/Cmd+W closes the active tab but never the Logs tab.
  const before = (await tabLabels()).length;
  await win.locator(".tabs .tab", { hasText: titles[2] }).first().click();
  await win.keyboard.press(`${mod}+W`);
  await win.waitForFunction((count) => document.querySelectorAll(".tabs .tab").length === count - 1, before, { timeout: 5000 });
  await win.locator(".tabs .tab", { hasText: "Logs" }).click();
  await win.keyboard.press(`${mod}+W`);
  await win.waitForTimeout(300);
  assert.equal((await tabLabels()).length, before - 1, "Ctrl+W closed the Logs tab or another tab");
  console.log("Ctrl+W closed the active tab only");
  await win.waitForTimeout(500);

  // The tray exists and its count is the one the status bar item shows.
  const shown = Number((await attention.textContent().catch(() => "")).match(/(\d+) need you/)?.[1] ?? 0);
  const tray = await sandbox.app.evaluate(() => globalThis.__argusDesktopTray());
  assert.ok(tray.exists, "no tray icon");
  assert.equal(tray.count, shown, "tray count differs from the status bar item");
  assert.equal(tray.tooltip, shown > 0 ? `Argus Desktop - ${shown} need you` : "Argus Desktop");
  console.log(`tray exists and counts ${shown} need you`);

  // Right-click in a webview: data-vscode-context is merged up the ancestors, the webview/context entry whose
  // `when` passes is listed with the editing items, and its command gets the merged object.
  await win.locator(".tabs .tab", { hasText: "Control Center" }).first().click();
  const page = board().locator("body");
  await page.evaluate((body) => {
    body.setAttribute("data-vscode-context", JSON.stringify({ webviewSection: "argusLink", url: "https://example.com/outer", text: "outer" }));
    const inner = document.createElement("div");
    inner.id = "ctx-probe";
    inner.setAttribute("data-vscode-context", JSON.stringify({ url: "https://example.com/inner" }));
    inner.style.cssText = "position:fixed;left:40px;top:40px;width:120px;height:40px;background:#444;z-index:99999";
    body.appendChild(inner);
  });
  const saved = await sandbox.app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await board().locator("#ctx-probe").click({ button: "right" });
    const menu = win.locator(".menu");
    await menu.waitFor({ timeout: 5000 });
    for (const label of ["Copy Link", "Copy Link Text", "Select All"]) {
      await menu.locator(".menu-item", { hasText: new RegExp(`^${label}$`) }).first().waitFor({ timeout: 2000 });
    }
    assert.equal(await menu.locator(".menu-item", { hasText: /^(Cut|Copy|Paste)$/ }).count(), 0, "editing items are offered with nothing selected or editable");
    await menu.locator(".menu-item", { hasText: /^Copy Link$/ }).click();
    await win.waitForFunction(() => !document.querySelector(".menu"));
    for (let i = 0; i < 20 && (await sandbox.app.evaluate(({ clipboard }) => clipboard.readText())) !== "https://example.com/inner"; i++) {
      await win.waitForTimeout(150);
    }
    assert.equal(await sandbox.app.evaluate(({ clipboard }) => clipboard.readText()), "https://example.com/inner", "the command did not get the merged context (nearest data-vscode-context wins)");
    console.log("webview right-click menu merged the context and ran the command");
  } finally {
    await sandbox.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved);
  }

  // Closing the window with close-to-tray on (set above: it is off by default on macOS) hides it; chats and the extension host keep running.
  await sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await win.waitForTimeout(500);
  assert.equal(await sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false, "the window did not hide");
  await sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
  await attention.waitFor({ timeout: 5000 });
  console.log("close hid the window to the tray; showing it again found everything running");

  // A crashed window page is reloaded and gets its tabs, status bar and tree back. Playwright's page object does not
  // survive the crash, so the page is read through the main process.
  const dom = (expression) => sandbox.app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code), expression);
  const tabsBefore = (await tabLabels()).filter((label) => label !== "Logs");
  await sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  const tabsNow = `[...document.querySelectorAll(".tabs .tab .label")].map((e) => e.textContent).filter((l) => l !== "Logs")`;
  let after = [];
  for (let i = 0; i < 100; i++) {
    after = await dom(tabsNow).catch(() => []);
    const ready = await dom(`document.querySelectorAll(".statusbar .status-item.clickable").length > 0 && document.querySelectorAll('.pane[data-view="argusSessions"] .tree-row').length >= ${titles.length}`).catch(() => false);
    if (after.length === tabsBefore.length && ready) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  assert.deepEqual(after, tabsBefore, "tabs differ after the page was reloaded");
  assert.equal(await dom(`document.querySelectorAll("iframe[data-panel]").length`), 1, "the active panel's page did not come back");
  console.log("renderer crash: page reloaded and tabs, tree and status bar replayed");
});
