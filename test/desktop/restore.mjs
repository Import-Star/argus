// `npm run test:desktop:restore`: the saved-layout milestone. Opens three chat tabs, quits, starts the app again on
// the same user data folder and checks that the three tabs come back as tabs, that only the tab that is shown (the
// Control Center) and then the one clicked are restored (only those call deserializeWebviewPanel), and that the saved
// layout is written before the panels are disposed. Everything runs on a throwaway HOME, daemon socket and user data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, windowLog } from "./harness.mjs";

const titles = ["Fix the login bug", "Write the release notes", "Tidy the build scripts"];
const sandbox = createSandbox("restore", { titles, deadlineMs: Number(process.env.SMOKE_DEADLINE_MS) || 100000 });

// Waits for the window's periodic save (about 1 s after each change) to put a layout on disk that passes `ok`.
// Polling instead of a fixed sleep keeps the checks true on a slow or busy machine.
async function savedLayout(layoutDir, ok, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try {
      const files = fs.readdirSync(layoutDir).filter((file) => file.endsWith(".json"));
      if (files.length === 1) {
        last = JSON.parse(fs.readFileSync(path.join(layoutDir, files[0]), "utf8"));
        if (ok(last)) {
          return last;
        }
      }
    } catch {
      // Not written yet, or caught between the temp file and the rename.
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for the saved layout; last seen: ${JSON.stringify(last?.tabs?.map((tab) => [tab.viewType, tab.title]))}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
const chatsHaveState = (layout) => layout.tabs.filter((tab) => tab.viewType === "argusChat").length === titles.length && layout.tabs.filter((tab) => tab.viewType === "argusChat").every((tab) => Array.isArray(tab.state?.sessionIds));

await sandbox.run(async ({ userData }) => {
  const restoring = () => windowLog(userData).split(/\r?\n/).filter((line) => line.includes("restoring "));
  const labels = (win) => win.locator(".tabs .tab .label").allTextContents();

  let win = await sandbox.launch();
  await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  const pane = win.locator('.pane[data-view="argusSessions"]');
  for (const title of titles) {
    const row = pane.locator(".tree-row", { hasText: title }).first();
    await row.waitFor({ timeout: 30000 });
    await row.click();
    await win.locator(".tabs .tab .label", { hasText: title }).first().waitFor({ timeout: 20000 });
  }
  console.log("three chat tabs are open");
  // Leave the Control Center in front, as the active tab to restore.
  await win.locator(".tabs .tab", { hasText: "Control Center" }).first().click();
  const layoutDir = path.join(userData, "layouts");
  // Each chat page saves its state (setState) once it has loaded; wait until the periodic save has all of it, with
  // the Control Center in front, so the quit below is tested on a layout that is complete.
  await savedLayout(layoutDir, (layout) => chatsHaveState(layout) && layout.tabs[layout.active]?.viewType === "argusControlCenter");
  const before = (await labels(win)).filter((label) => label !== "Logs");
  assert.equal(restoring().length, 0, "a first run must not restore anything");

  await sandbox.app.close();
  sandbox.app = undefined;
  const files = fs.readdirSync(layoutDir).filter((file) => file.endsWith(".json"));
  assert.equal(files.length, 1, `layout files: ${files}`);
  const layout = JSON.parse(fs.readFileSync(path.join(layoutDir, files[0]), "utf8"));
  assert.ok(layout.tabs.length >= 4, `the layout lost tabs, or was saved after the panels were closed: ${JSON.stringify(layout.tabs.map((tab) => [tab.viewType, tab.title]))}`);
  assert.equal(layout.tabs[layout.active].viewType, "argusControlCenter");
  assert.ok(layout.tabs.filter((tab) => tab.viewType === "argusChat").every((tab) => Array.isArray(tab.state?.sessionIds)), "chat tabs lost their setState value");
  console.log("quit saved the layout with all the tabs and their state");

  win = await sandbox.launch();
  await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  for (const title of titles) {
    await win.locator(".tabs .tab .label", { hasText: title }).first().waitFor({ timeout: 20000 });
  }
  assert.deepEqual((await labels(win)).filter((label) => label !== "Logs").sort(), before.sort(), "the same tabs came back");
  // Only the shown tab (the Control Center) was restored: one page, one serializer call.
  await win.locator('iframe[data-panel]').first().waitFor();
  await win.waitForTimeout(1500);
  assert.equal(await win.locator("iframe[data-panel]").count(), 1, "more than the active tab was restored");
  assert.deepEqual(restoring().map((line) => /restoring (\w+)/.exec(line)?.[1]), ["argusControlCenter"]);
  console.log("tabs listed again; only the shown one restored");

  // Clicking a chat tab restores that one, and only that one.
  await win.locator(".tabs .tab", { hasText: titles[1] }).first().click();
  await win.locator("iframe.frame:not(.hidden)").waitFor({ timeout: 20000 });
  await win.frameLocator("iframe.frame:not(.hidden)").locator("textarea, [contenteditable='true']").first().waitFor({ timeout: 30000 });
  assert.deepEqual(restoring().map((line) => /restoring (\w+)/.exec(line)?.[1]), ["argusControlCenter", "argusChat"]);
  assert.ok(restoring()[1].includes(titles[1]), restoring()[1]);
  // The restored Control Center keeps its page while hidden (retainContextWhenHidden survives the restart): two pages.
  assert.equal(await win.locator("iframe[data-panel]").count(), 2);
  console.log("clicking a tab restored only that chat, and its composer renders");

  // A second click on the same tab, and on the board, restores nothing more.
  await win.locator(".tabs .tab", { hasText: "Control Center" }).first().click();
  await win.locator(".tabs .tab", { hasText: titles[1] }).first().click();
  await win.waitForTimeout(500);
  assert.equal(restoring().length, 2);
  console.log("showing it again restores nothing more");

  // A hard kill (a shutdown, a crash) must not lose the layout: the periodic save has to reach the disk by itself.
  fs.rmSync(layoutDir, { recursive: true, force: true });
  await win.locator(".tabs .tab", { hasText: titles[0] }).first().click();
  // The periodic save alone (no quit) has to bring the layout back to disk before the kill.
  await savedLayout(layoutDir, (layout) => layout.tabs.length >= 4);
  const pid = sandbox.app.process().pid;
  sandbox.app = undefined;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)]);
  } else {
    process.kill(pid, "SIGKILL");
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const saved = fs.readdirSync(layoutDir).filter((file) => file.endsWith(".json"));
  assert.equal(saved.length, 1, `no layout written before the kill: ${saved}`);
  const killed = JSON.parse(fs.readFileSync(path.join(layoutDir, saved[0]), "utf8"));
  assert.ok(killed.tabs.length >= 4, `the periodic save lost tabs: ${killed.tabs.length}`);
  console.log("a hard kill still left the saved layout");
});
