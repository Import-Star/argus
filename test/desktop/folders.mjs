// `npm run test:desktop:folders`: picking folders in the real app. An empty window opens on the start screen with the
// recent list; clicking a recent folder reuses that window; the sidebar header names the folder and opens the folder
// menu; opening a folder another window has focuses that window; a window that has a folder asks "This Window / New
// Window" (or follows argus.desktop.openFolderIn); Ctrl/Cmd-click opens a new window; Close Folder empties the window;
// Welcome opens from the palette; the recent list can be edited. Native dialogs are stubbed, so nothing blocks.
// Throwaway HOME, daemon socket and user data folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, mod } from "./harness.mjs";

const sandbox = createSandbox("folders", { titles: ["Fix the login bug"], deadlineMs: Number(process.env.SMOKE_DEADLINE_MS) || 120000 });
sandbox.expectDaemon = false;

await sandbox.run(async ({ userData, work, work2, tmp, idleSetting }) => {
  const work3 = path.join(tmp, "work3");
  const work4 = path.join(tmp, "work4");
  fs.mkdirSync(work3, { recursive: true });
  fs.mkdirSync(work4, { recursive: true });
  // The first version of the file held plain folder strings; it must still load.
  fs.writeFileSync(path.join(userData, "recentFolders.json"), JSON.stringify([work2, { kind: "folder", path: work }]));

  const empty = await sandbox.launch([]);
  const watch = (page) => {
    page.on("pageerror", (error) => sandbox.problems.push(`page error: ${error.message}`));
    page.on("console", (msg) => msg.type() === "error" && sandbox.problems.push(`console error: ${msg.text()}`));
  };
  sandbox.app.on("window", watch);
  const wait = async (what, check, ms = 20000) => {
    const until = Date.now() + ms;
    for (;;) {
      const value = await check().catch(() => undefined);
      if (value) return value;
      assert.ok(Date.now() < until, `timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  };
  const windows = () => sandbox.app.evaluate(() => globalThis.__argusDesktopWindows());
  const titles = () => sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()).sort());
  const countIs = (n) => wait(`${n} window(s)`, async () => (await windows()).length === n);
  // The page of the window whose sidebar header shows `name`.
  const pageFor = (name) =>
    wait(`window for ${name}`, async () => {
      for (const page of sandbox.app.windows()) {
        if (!page.isClosed() && (await page.locator("[data-folder-header] .folder-name").textContent({ timeout: 500 }).catch(() => "")) === name) return page;
      }
    });
  const stubDialogs = (pick, response) =>
    sandbox.app.evaluate(({ dialog }, [file, answer]) => {
      globalThis.__boxCalls = 0;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      dialog.showMessageBox = async () => {
        globalThis.__boxCalls++;
        return { response: answer, checkboxChecked: false };
      };
    }, [pick, response]);
  const boxCalls = () => sandbox.app.evaluate(() => globalThis.__boxCalls);
  const recentFile = () => JSON.parse(fs.readFileSync(path.join(userData, "recentFolders.json"), "utf8"));
  const openMenu = async (page) => {
    await page.locator("[data-folder-header]").click();
    await page.locator(".quick .quick-item").first().waitFor({ timeout: 5000 });
  };
  const menuLabels = (page) => page.locator(".quick .quick-item .quick-label").allTextContents();
  const pickItem = (page, text) => page.locator(".quick .quick-item", { hasText: text }).first().click();

  // ---- an empty window shows the start screen --------------------------------------------------------------------
  await empty.locator("[data-start-screen]:not(.hidden)").waitFor({ timeout: 30000 });
  assert.equal(await empty.locator("[data-folder-header] .folder-name").textContent(), "No folder");
  assert.deepEqual(await titles(), ["Argus Desktop"]);
  assert.ok(await empty.locator(".tabs .tab.active", { hasText: "Welcome" }).count(), "the Welcome tab is not in front");
  assert.equal(await empty.locator("[data-recent]").count(), 2);
  assert.equal(await empty.locator("[data-recent]").first().getAttribute("data-recent"), work2, "recent list order");
  assert.equal(await empty.evaluate(() => document.activeElement?.getAttribute("data-start")), "open-folder", "the first action has the keyboard focus");
  // The board opens too, behind the start screen.
  await empty.waitForSelector("iframe[data-panel]", { timeout: 30000, state: "attached" });
  assert.ok(await empty.locator("[data-start-screen]:not(.hidden)").count(), "the board took the front from the start screen");
  console.log("an empty window opens on the start screen with the recent list");

  // Ctrl/Cmd-click opens a new window even though this one has no folder.
  await empty.locator(`[data-recent=${JSON.stringify(work)}]`).click({ modifiers: [mod] });
  await countIs(2);
  const inWork = await pageFor("work");
  assert.ok((await titles()).includes("work - Argus Desktop"), JSON.stringify(await titles()));
  console.log("Ctrl/Cmd-click opens a new window, titled '<folder> - Argus Desktop'");

  // A plain click reuses the empty window: same window count, the empty one is replaced.
  await empty.locator(`[data-recent=${JSON.stringify(work2)}]`).click();
  const inWork2 = await pageFor("work2");
  await countIs(2);
  assert.ok(empty.isClosed() || (await empty.locator("[data-folder-header] .folder-name").textContent().catch(() => "work2")) === "work2");
  assert.deepEqual(await titles(), ["work - Argus Desktop", "work2 - Argus Desktop"]);
  assert.equal((await boxCalls()) ?? 0, 0, "asked about a window with no folder");
  console.log("a recent folder opens in the empty window, which is reused");

  // ---- the folder menu --------------------------------------------------------------------------------------------
  await openMenu(inWork2);
  const labels = await menuLabels(inWork2);
  for (const wanted of ["Open Folder...", process.platform === "darwin" ? "Reveal in Finder" : process.platform === "win32" ? "Reveal in File Explorer" : "Reveal in File Manager", "Close Folder", "work"]) {
    assert.ok(labels.some((label) => label.includes(wanted)), `folder menu lacks ${wanted}: ${labels}`);
  }
  await inWork2.keyboard.press("Escape");
  await inWork2.locator(".quick").waitFor({ state: "detached" });
  console.log("the sidebar header names the folder and opens the folder menu");

  // The same folder in another window focuses that window: no new window, no question.
  await stubDialogs(work, 1);
  await openMenu(inWork2);
  await pickItem(inWork2, "Open Folder...");
  await inWork2.waitForTimeout(1500);
  assert.equal((await windows()).length, 2);
  assert.equal(await boxCalls(), 0, "asked about a folder that is already open");
  console.log("opening an open folder focuses its window");

  // A window with a folder asks. Answer New Window (1): a third window.
  await stubDialogs(work3, 1);
  await openMenu(inWork2);
  await pickItem(inWork2, "Open Folder...");
  await countIs(3);
  const inWork3 = await pageFor("work3");
  assert.equal(await boxCalls(), 1);
  // This Window (0): the window of work3 becomes work4's, same window count.
  await stubDialogs(work4, 0);
  await openMenu(inWork3);
  await pickItem(inWork3, "Open Folder...");
  const inWork4 = await pageFor("work4");
  await countIs(3);
  assert.equal(await boxCalls(), 1);
  assert.deepEqual(await titles(), ["work - Argus Desktop", "work2 - Argus Desktop", "work4 - Argus Desktop"]);
  console.log("a window with a folder asks, and New Window / This Window both work");

  // Cancel (2) changes nothing.
  await stubDialogs(work3, 2);
  await openMenu(inWork4);
  await pickItem(inWork4, "Open Folder...");
  await wait("the question", async () => (await boxCalls()) === 1);
  await inWork4.waitForTimeout(500);
  assert.deepEqual(await titles(), ["work - Argus Desktop", "work2 - Argus Desktop", "work4 - Argus Desktop"]);

  // argus.desktop.openFolderIn = newWindow: no question.
  fs.writeFileSync(path.join(userData, "settings.json"), `{\n${idleSetting}\n  "argus.desktop.openFolderIn": "newWindow"\n}\n`);
  await stubDialogs(work3, 0);
  await openMenu(inWork4);
  await pickItem(inWork4, "Open Folder...");
  await countIs(4);
  assert.equal(await boxCalls(), 0, "the setting did not skip the question");
  console.log("Cancel changes nothing; argus.desktop.openFolderIn skips the question");
  await (await pageFor("work3")).evaluate(() => 0);
  await sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith("work3"))?.close());
  await countIs(3);

  // ---- Close Folder -----------------------------------------------------------------------------------------------
  await openMenu(inWork4);
  await pickItem(inWork4, "Close Folder");
  await wait("an empty window", async () => (await titles()).includes("Argus Desktop"));
  await countIs(3);
  const nowEmpty = await wait("the start screen", async () => sandbox.app.windows().find((p) => !p.isClosed() && p !== empty && p !== inWork && p !== inWork2 && p !== inWork4));
  await nowEmpty.locator("[data-start-screen]:not(.hidden)").waitFor({ timeout: 20000 });
  assert.equal(await nowEmpty.locator("[data-folder-header] .folder-name").textContent(), "No folder");
  console.log("Close Folder leaves an empty window on the start screen");

  // ---- Welcome from the palette, the menus ------------------------------------------------------------------------
  await inWork.bringToFront();
  await inWork.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await inWork.keyboard.press(`${mod}+Shift+P`);
  const input = inWork.locator(".quick .quick-input");
  await input.waitFor({ timeout: 5000 });
  await input.fill("Argus Desktop: Welcome");
  await inWork.locator(".quick .quick-item", { hasText: "Argus Desktop: Welcome" }).first().click();
  await inWork.locator("[data-start-screen]:not(.hidden)").waitFor({ timeout: 10000 });
  assert.ok(await inWork.locator(".tabs .tab.active", { hasText: "Welcome" }).count());
  await inWork.keyboard.press(`${mod}+W`); // Ctrl/Cmd+W closes the Welcome tab like its x button
  await inWork.locator("[data-start-screen]").waitFor({ state: "detached" });
  const help = await sandbox.app.evaluate(() => globalThis.__argusDesktopMenu("Help"));
  const file = await sandbox.app.evaluate(() => globalThis.__argusDesktopMenu("File"));
  assert.ok(help.includes("Welcome"), `Help menu: ${help}`);
  assert.ok(file.includes("Open Folder...") && file.includes("Open Recent") && file.includes("Close Folder"), `File menu: ${file}`);
  console.log("Welcome opens from the palette and closes; the Help and File menus have their items");

  // ---- the recent list ---------------------------------------------------------------------------------------------
  assert.deepEqual(recentFile().map((entry) => entry.path).slice(0, 2).sort(), [work3, work4].sort(), "folders opened were not remembered");
  await nowEmpty.locator("[data-recent]").first().waitFor();
  const before = await nowEmpty.locator("[data-recent]").count();
  const gone = await nowEmpty.locator("[data-recent]").first().getAttribute("data-recent");
  await nowEmpty.locator(`[data-remove-recent=${JSON.stringify(gone)}]`).click();
  await wait("one row less", async () => (await nowEmpty.locator("[data-recent]").count()) === before - 1);
  assert.ok(!recentFile().some((entry) => entry.path === gone));
  await nowEmpty.locator('[data-start="clear-recent"]').click();
  await nowEmpty.getByText("No recent folders yet.").waitFor();
  assert.deepEqual(recentFile(), []);
  // The other windows saw it too.
  assert.equal(await inWork.locator("[data-start-screen] [data-recent]").count(), 0);
  console.log("a recent folder can be removed and the list cleared");
});
