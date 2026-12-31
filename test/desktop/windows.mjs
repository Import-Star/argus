// `npm run test:desktop:windows`: more windows in one app process. A second window on another folder (opened from the
// palette's Open Recent) shows only that folder's sessions, opening an open folder focuses its window, a setting
// changed in one window shows in the other, closing one window keeps the other, and a second launch of the app hands
// its folder to the running one (the single-instance lock). Throwaway HOME, daemon socket and user data folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { background, createSandbox, mod } from "./harness.mjs";

const titles = ["Fix the login bug", "Write the release notes"];
const other = "Review the other project";
const sandbox = createSandbox("windows", { titles, extraSessions: [{ prompt: other, folder: "work2" }], deadlineMs: Number(process.env.SMOKE_DEADLINE_MS) || 100000 });
sandbox.expectDaemon = false;

await sandbox.run(async ({ userData, work, work2 }) => {
  fs.writeFileSync(path.join(userData, "recentFolders.json"), JSON.stringify([work2]));
  const win1 = await sandbox.launch();
  const windows = () => sandbox.app.evaluate(() => globalThis.__argusDesktopWindows());
  const rows = (page) => page.locator('.pane[data-view="argusSessions"] .tree-row').allTextContents();
  const treeHas = async (page, title) => page.locator('.pane[data-view="argusSessions"] .tree-row', { hasText: title }).first().waitFor({ timeout: 30000 });

  for (const title of titles) await treeHas(win1, title);
  assert.ok(!(await rows(win1)).some((text) => text.includes(other)), "window 1 shows the other folder's session");
  console.log("window 1 shows only its own folder's sessions");

  // Open Recent from the palette opens a second window (the app has one process: Electron's windows() lists both).
  const openRecent = async (page, folder) => {
    await sandbox.app.evaluate(({ BrowserWindow }, title) => BrowserWindow.getAllWindows().find((w) => w.getTitle().includes(title) || title === "")?.focus(), "");
    await page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press(`${mod}+Shift+P`);
    const input = page.locator(".quick .quick-input");
    await input.waitFor({ timeout: 5000 });
    await input.fill("Open Recent");
    await page.locator(".quick .quick-item", { hasText: "Open Recent" }).first().click();
    await page.locator(".quick .quick-item", { hasText: folder }).first().waitFor({ timeout: 10000 });
    await page.locator(".quick .quick-item", { hasText: folder }).first().click();
  };
  // Window 1 has a folder, so Open Recent asks "This Window / New Window / Cancel": answer New Window.
  await sandbox.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  const secondWindow = sandbox.app.waitForEvent("window", { timeout: 30000 });
  await openRecent(win1, path.basename(work2));
  const win2 = await secondWindow;
  win2.on("pageerror", (error) => sandbox.problems.push(`page error (window 2): ${error.message}`));
  await treeHas(win2, other);
  assert.ok(!(await rows(win2)).some((text) => titles.some((title) => text.includes(title))), "window 2 shows window 1's sessions");
  assert.equal((await windows()).length, 2);
  console.log("second window shows only its folder's sessions");

  // Opening a folder that is already open focuses its window, no third window.
  await win2.locator(".statusbar").waitFor();
  await openRecent(win2, path.basename(work2));
  await win2.waitForTimeout(1500);
  assert.equal((await windows()).length, 2, "a third window opened for the same folder");
  console.log("the same folder focuses its window");

  // A setting changed in window 1 shows in window 2.
  const settingsOf = (page) => page.evaluate(() => 0);
  await settingsOf(win1);
  const toggle = async (page, wanted) => {
    await page.locator(".tabs .tab", { hasText: "Control Center" }).first().click();
    const frame = page.frameLocator("iframe.frame:not(.hidden)").first();
    await frame.locator('[data-tab="settings"], button:has-text("Settings"), a:has-text("Settings")').first().click();
    const box = frame.locator("label, .setting, .row", { hasText: "Close to tray" }).locator('input[type="checkbox"]').first();
    await box.waitFor({ timeout: 15000 });
    if (wanted === undefined) return box;
    if ((await box.isChecked()) !== wanted) await box.click();
    return box;
  };
  const before = await (await toggle(win2, undefined)).isChecked();
  await toggle(win1, !before);
  await win2.waitForTimeout(1500);
  const after = await (await toggle(win2, undefined)).isChecked();
  assert.equal(after, !before, "the setting did not reach the other window");
  console.log("a settings toggle in one window shows in the other");

  // A second launch of the app hands its folder to this process and exits (single-instance lock).
  const { spawnSync } = await import("node:child_process");
  const { createRequire } = await import("node:module");
  const third = path.join(path.dirname(work), "work3");
  fs.mkdirSync(third, { recursive: true });
  const electronPath = createRequire(import.meta.url)("electron");
  // Playwright adds --no-sandbox for the app it starts; this plain launch needs it too on a Linux runner (root, or a chrome-sandbox that is not setuid).
  const launched = spawnSync(electronPath, [...(process.platform === "linux" ? ["--no-sandbox"] : []), ...background, "out/desktop/main.js", "--folder", third], { cwd: sandbox.env.PWD ?? process.cwd(), env: sandbox.env, timeout: 30000 });
  assert.equal(launched.status, 0, "the second instance did not exit");
  const deadline = Date.now() + 20000;
  while ((await windows()).length < 3 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  assert.equal((await windows()).length, 3, "the second launch did not open its folder in this process");
  console.log("a second launch opened its folder in the running app");

  // argus:// links go to the window of their folder (the hook answers which window, without starting a chat).
  const routed = (folder) => sandbox.app.evaluate((_, link) => globalThis.__argusDesktopRouteLink(link), `argus://new-agent?cwd=${encodeURIComponent(folder)}`);
  assert.equal((await routed(third))?.folder, third);
  assert.equal((await routed(work2))?.folder, work2);
  assert.equal((await routed(path.join(work, "src")))?.folder, work, "a folder inside a window's folder goes to that window");
  console.log("argus:// links route to the window of their folder");

  // Closing one window leaves the others running.
  await sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith("work3"))?.close());
  const closeDeadline = Date.now() + 10000;
  while ((await windows()).length > 2 && Date.now() < closeDeadline) await new Promise((r) => setTimeout(r, 200));
  assert.equal((await windows()).length, 2);
  await treeHas(win1, titles[0]);
  const bounds = JSON.parse(fs.readFileSync(path.join(userData, "windowBounds.json"), "utf8"));
  assert.ok(Object.keys(bounds).length >= 1 && Object.values(bounds).every((b) => b.width >= 300 && b.height >= 200), JSON.stringify(bounds));
  console.log("closing a window keeps the others; its bounds were saved for its folder");

  // File > New Window opens a new window each time, even though one with no folder may already be open.
  const countBefore = (await windows()).length;
  for (let n = 1; n <= 2; n++) {
    await sandbox.app.evaluate(() => globalThis.__argusDesktopNewWindow());
    const until = Date.now() + 15000;
    while ((await windows()).length < countBefore + n && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
    assert.equal((await windows()).length, countBefore + n, `New Window #${n} opened nothing`);
  }
  console.log("New Window opens a window each time");
});
