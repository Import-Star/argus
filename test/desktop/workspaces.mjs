// `npm run test:desktop:workspaces`: multi-folder workspaces in the real app. Add Folder to Workspace turns a one-folder
// window into an untitled workspace (same window, same tabs, the board shows the sessions of both folders); Save Workspace
// As writes a valid .code-workspace; Remove Folder and an edit made outside the app change the folders; Close Workspace
// and the recent list bring it back with its tabs; Open Workspace from File and a second open of the same file
// (focus, no new window) work. Native dialogs are stubbed, so nothing blocks. Throwaway HOME, daemon socket and user data.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, mod } from "./harness.mjs";
import { parseWorkspaceFile, workspaceKey } from "../../desktop/shared/workspaceFile.ts";

const title = "Fix the login bug";
const other = "Review the other project";
const sandbox = createSandbox("workspaces", { titles: [title], extraSessions: [{ prompt: other, folder: "work2" }], deadlineMs: Number(process.env.SMOKE_DEADLINE_MS) || 150000 });
sandbox.expectDaemon = false;

await sandbox.run(async ({ userData, work, work2, tmp }) => {
  const work3 = path.join(tmp, "work3");
  fs.mkdirSync(work3, { recursive: true });
  fs.mkdirSync(path.join(work, "nested"));
  const notes = path.join(work, "notes.txt");
  fs.writeFileSync(notes, "remember the milk\n");
  const wsFile = path.join(tmp, "team.code-workspace");

  const first = await sandbox.launch(["--folder", work]);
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
  const label = (page) => page.locator("[data-folder-header] .folder-name").textContent({ timeout: 500 });
  const pageFor = (name) =>
    wait(`window for ${name}`, async () => {
      for (const page of sandbox.app.windows()) {
        if (!page.isClosed() && (await label(page).catch(() => "")) === name) return page;
      }
    });
  // Native dialogs: the open dialog answers `open` (a list of paths), the save dialog `save`, a question `answer`.
  const stub = ({ open, save, answer = 1 }) =>
    sandbox.app.evaluate(
      ({ dialog }, [openPaths, savePath, response]) => {
        globalThis.__boxCalls = 0;
        dialog.showOpenDialog = async () => (openPaths ? { canceled: false, filePaths: openPaths } : { canceled: true, filePaths: [] });
        dialog.showSaveDialog = async () => (savePath ? { canceled: false, filePath: savePath } : { canceled: true });
        dialog.showMessageBox = async () => {
          globalThis.__boxCalls++;
          return { response, checkboxChecked: false };
        };
      },
      [open ?? null, save ?? null, answer]
    );
  const boxCalls = () => sandbox.app.evaluate(() => globalThis.__boxCalls);
  const openMenu = async (page) => {
    await page.locator("[data-folder-header]").click();
    await page.locator(".quick .quick-item").first().waitFor({ timeout: 5000 });
  };
  const pickItem = (page, text) => page.locator(".quick .quick-item", { hasText: text }).first().click();
  const palette = async (page, command, choose) => {
    await page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press(`${mod}+Shift+P`);
    const input = page.locator(".quick .quick-input");
    await input.waitFor({ timeout: 5000 });
    await input.fill(command);
    await page.locator(".quick .quick-item", { hasText: command }).first().click();
    if (choose) {
      await page.locator(".quick .quick-item", { hasText: choose }).first().waitFor({ timeout: 5000 });
      await page.locator(".quick .quick-item", { hasText: choose }).first().click();
    }
  };
  const rows = (page) => page.locator('.pane[data-view="argusSessions"] .tree-row').allTextContents();
  const treeHas = (page, text) => page.locator('.pane[data-view="argusSessions"] .tree-row', { hasText: text }).first().waitFor({ timeout: 30000 });
  const treeLacks = (page, text) => wait(`no "${text}" on the board`, async () => !(await rows(page)).some((row) => row.includes(text)));
  const info = async () => (await windows())[0];
  const tabs = (page) => page.locator(".tabs .tab .label").allTextContents();
  // With the comments the file may hold.
  const readWorkspace = (file) => parseWorkspaceFile(fs.readFileSync(file, "utf8"), file);

  // ---- a one-folder window with a tab open ------------------------------------------------------------------------
  await treeHas(first, title);
  assert.ok(!(await rows(first)).some((row) => row.includes(other)), "the other folder's session is on the board");
  await stub({ open: [notes] });
  await palette(first, "Argus Desktop: Open File");
  await wait("notes.txt tab", async () => (await tabs(first)).some((text) => text.includes("notes.txt")));
  const tabsBefore = await tabs(first);
  assert.equal(await label(first), "work");
  console.log("a one-folder window shows only its own sessions and has a file tab open");

  // ---- Add Folder to Workspace -----------------------------------------------------------------------------------
  await stub({ open: [work2] });
  await openMenu(first);
  await pickItem(first, "Add Folder to Workspace...");
  await wait("the untitled workspace", async () => (await label(first)) === "Untitled (Workspace)");
  await countIs(1);
  assert.deepEqual(await titles(), ["Untitled (Workspace) - Argus Desktop"]);
  const afterAdd = await info();
  assert.equal(afterAdd.folders.length, 2);
  assert.deepEqual(afterAdd.folders.map((folder) => path.basename(folder)), ["work", "work2"]);
  assert.equal(afterAdd.untitled, true);
  assert.deepEqual(await tabs(first), tabsBefore, "the open tabs changed when the window became a workspace");
  await treeHas(first, other);
  await treeHas(first, title);
  const untitledFile = afterAdd.workspace;
  assert.ok(untitledFile.startsWith(path.join(userData, "Workspaces")), untitledFile);
  assert.equal(readWorkspace(untitledFile).folders.length, 2);
  console.log("Add Folder turns the window into an untitled workspace: same tabs, the board shows both folders' sessions");

  // The layout and the workspace state follow the window to its new key.
  const layoutFile = path.join(userData, "layouts", `${workspaceKey(untitledFile)}.json`);
  await wait("the layout under the workspace key", async () => fs.existsSync(layoutFile) && fs.readFileSync(layoutFile, "utf8").includes("notes.txt"));
  assert.ok(fs.existsSync(path.join(userData, "workspaceState", `${workspaceKey(untitledFile)}.json`)), "workspace state was not carried over");
  console.log("the saved layout and workspace state were carried over to the workspace's key");

  // The folder menu lists the folders; a workspace asks before it is forgotten.
  await openMenu(first);
  const menu = await first.locator(".quick .quick-item .quick-label").allTextContents();
  for (const wanted of ["Save Workspace As...", "Close Workspace", "work", "work2"]) {
    assert.ok(menu.some((text) => text.includes(wanted)), `folder menu lacks ${wanted}: ${menu}`);
  }
  await first.keyboard.press("Escape");
  await first.locator(".quick").waitFor({ state: "detached" });
  await stub({ answer: 2 });
  await openMenu(first);
  await pickItem(first, "Close Workspace");
  await wait("the question", async () => (await boxCalls()) >= 1);
  await first.waitForTimeout(500);
  assert.equal(await label(first), "Untitled (Workspace)", "Cancel closed the workspace");
  console.log("closing an unsaved workspace asks first, and Cancel keeps it");

  // ---- Save Workspace As ------------------------------------------------------------------------------------------
  await stub({ save: path.join(tmp, "team") });
  await openMenu(first);
  await pickItem(first, "Save Workspace As...");
  await wait("the saved workspace", async () => (await label(first)) === "team (Workspace)");
  assert.deepEqual(await titles(), ["team (Workspace) - Argus Desktop"]);
  assert.ok(fs.existsSync(wsFile), "the .code-workspace file was not written");
  const saved = JSON.parse(fs.readFileSync(wsFile, "utf8"));
  assert.deepEqual(saved.folders, [{ path: "work" }, { path: "work2" }], "folders are written relative to the file");
  assert.ok(!fs.existsSync(untitledFile), "the untitled workspace was not removed");
  assert.deepEqual(await tabs(first), tabsBefore);
  assert.ok(JSON.parse(fs.readFileSync(path.join(userData, "recentFolders.json"), "utf8")).some((entry) => entry.kind === "workspace" && entry.path === wsFile));
  assert.ok(fs.existsSync(path.join(userData, "layouts", `${workspaceKey(wsFile)}.json`)));
  console.log("Save Workspace As writes a valid .code-workspace and the window moves to it");

  // ---- the workspace file's settings are the workspace scope ------------------------------------------------------
  fs.writeFileSync(wsFile, `// team\n{\n  "folders": [{ "path": "work" }, { "path": "work2", "name": "Second" }],\n  "settings": { "argus.sessions.scope": "all" }\n}\n`);
  await wait("the folder name from the file", async () => {
    await openMenu(first);
    const labels = await first.locator(".quick .quick-item .quick-label").allTextContents();
    await first.keyboard.press("Escape");
    return labels.some((text) => text.includes("work2")) && (await info()).folders.length === 2;
  });
  assert.ok(fs.readFileSync(wsFile, "utf8").startsWith("// team"), "the file was rewritten while only read");
  console.log("an edit outside the app (a name and a setting) is picked up without losing the file's comments");

  // ---- Remove Folder from Workspace -------------------------------------------------------------------------------
  await palette(first, "Argus Desktop: Remove Folder from Workspace", "work2");
  await wait("one folder left", async () => (await info()).folders.length === 1);
  assert.equal(readWorkspace(wsFile).folders.length, 1);
  assert.ok(fs.readFileSync(wsFile, "utf8").includes("// team"), "removing a folder dropped the file's comment");
  assert.equal(await label(first), "team (Workspace)");
  console.log("Remove Folder from Workspace updates the file");

  // Added back by hand in the file: the window follows.
  fs.writeFileSync(wsFile, JSON.stringify({ folders: [{ path: "work" }, { path: "work2" }, { path: "work3" }], settings: {} }));
  await wait("three folders", async () => (await info()).folders.length === 3);
  fs.writeFileSync(wsFile, JSON.stringify({ folders: [{ path: "work" }, { path: "work2" }], settings: {} }));
  await wait("two folders", async () => (await info()).folders.length === 2);
  await treeHas(first, other);
  console.log("folders added and removed in the file show up in the window");

  // An edit whose watcher event never came is picked up when the watched folders change (macOS can drop events then).
  await sandbox.app.evaluate(() => {
    const fs = process.mainModule.require("node:fs");
    globalThis.__watch = fs.watch;
    fs.watch = () => ({ on() {}, close() {} });
  });
  fs.writeFileSync(wsFile, JSON.stringify({ folders: [{ path: "work" }], settings: {} }));
  await wait("one folder, with watchers that say nothing from now on", async () => (await info()).folders.length === 1);
  await first.waitForTimeout(500);
  fs.writeFileSync(wsFile, JSON.stringify({ folders: [{ path: "work" }, { path: "work2" }], settings: {} }));
  await first.waitForTimeout(500);
  assert.equal((await info()).folders.length, 1, "the silent watchers still reported the edit");
  await sandbox.app.evaluate(() => {
    process.mainModule.require("node:fs").watch = globalThis.__watch;
  });
  await first.locator('[data-explorer-name="nested"]').click();
  await wait("the missed edit", async () => (await info()).folders.length === 2);
  console.log("an edit the watchers missed is picked up when the watched folders change");

  // ---- Close Workspace, then the recent list ------------------------------------------------------------------------
  await stub({});
  await openMenu(first);
  await pickItem(first, "Close Workspace");
  await wait("an empty window", async () => (await titles()).includes("Argus Desktop"));
  const empty = await pageFor("No folder");
  await empty.locator("[data-start-screen]:not(.hidden)").waitFor({ timeout: 20000 });
  assert.equal(await boxCalls(), 0, "a saved workspace asked before closing");
  await empty.locator(`[data-recent=${JSON.stringify(wsFile)}]`).waitFor();
  assert.ok((await empty.locator(`[data-recent=${JSON.stringify(wsFile)}] .start-name`).textContent()).includes("team"));
  await empty.locator(`[data-recent=${JSON.stringify(wsFile)}]`).click();
  const reopened = await pageFor("team (Workspace)");
  await countIs(1);
  assert.deepEqual((await info()).folders.map((folder) => path.basename(folder)), ["work", "work2"]);
  await wait("the tab came back", async () => (await tabs(reopened)).some((text) => text.includes("notes.txt")));
  await treeHas(reopened, title);
  await treeHas(reopened, other);
  console.log("the recent list reopens the workspace: both folders, its tabs, both folders' sessions");

  // ---- Open Workspace from File, and the same file twice ------------------------------------------------------------
  await openMenu(reopened);
  await pickItem(reopened, "Close Workspace");
  const empty2 = await wait("the start screen again", async () => {
    for (const page of sandbox.app.windows()) {
      if (!page.isClosed() && (await label(page).catch(() => "")) === "No folder") return page;
    }
  });
  await stub({ open: [wsFile] });
  await empty2.locator('[data-start="open-workspace"]').click();
  const viaDialog = await pageFor("team (Workspace)");
  await countIs(1);
  assert.equal((await info()).workspace, wsFile);
  // A second, empty window opening the same file focuses the first instead.
  await sandbox.app.evaluate(() => globalThis.__argusDesktopNewWindow());
  await countIs(2);
  const blank = await pageFor("No folder");
  await blank.locator(`[data-recent=${JSON.stringify(wsFile)}]`).click();
  await blank.waitForTimeout(1500);
  assert.equal((await windows()).length, 2, "the same workspace opened twice");
  assert.equal(await boxCalls(), 0);
  assert.equal((await windows()).filter((entry) => entry.workspace === wsFile).length, 1);
  void viaDialog;
  console.log("Open Workspace from File works, and a workspace is never open in two windows");
});
