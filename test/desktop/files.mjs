// `npm run test:desktop:files`: Go to File (Ctrl/Cmd+P) in the real app on throwaway state. Ctrl+P lists the files of the
// folder (not node_modules), matches by name and path, highlights the letters, opens the chosen file in an editor tab,
// jumps to a line with file:line, shows recently opened files first when the box is empty, finds a file made after the
// list was cached, prefixes the folder name in a workspace of two folders, and in a window with no folder shows a hint.
// It also drives the Explorer in the sidebar: tree, expand, open, live updates, New File, Rename, Delete, keys, copy path,
// kept state after a restart, one root per folder in a workspace, and the Open Folder button with no folder.
// Native dialogs are stubbed, so nothing blocks. Not part of `npm test` (needs the Electron binary and a display).
// Run `npm run compile` first.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, shortcut, mod } from "./harness.mjs";

const sandbox = createSandbox("files", { deadlineMs: Number(process.env.FILES_DEADLINE_MS) || 120000 });
sandbox.expectDaemon = false;

await sandbox.run(async ({ work, work2 }) => {
  const write = (root, file, text = "x\n") => {
    const full = path.join(root, ...file.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };
  const lines = Array.from({ length: 30 }, (_, i) => `line number ${i + 1}`).join("\n") + "\n";
  write(work, "src/alpha.ts", lines);
  write(work, "src/shell/main.tsx", "export {};\n");
  write(work, "README.md", "# Readme\n");
  write(work, "notes/todo.md", "- todo\n");
  write(work, "node_modules/dep/ignored.js", "x\n");
  write(work, ".git/config", "x\n");
  write(work2, "src/beta.ts", "export {};\n");

  let first = await sandbox.launch();
  await first.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  const wait = async (what, check, ms = 20000) => {
    const until = Date.now() + ms;
    for (;;) {
      const value = await check().catch(() => undefined);
      if (value) return value;
      assert.ok(Date.now() < until, `timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  };
  // Ctrl/Cmd+P as the OS delivers it (the focus may be in a webview frame).
  const quickOpen = async (page) => {
    await shortcut(sandbox.app, "P", [mod]);
    const input = page.locator(".quick .quick-input");
    await input.waitFor({ timeout: 5000 });
    return input;
  };
  const closeQuick = async (page) => {
    await page.keyboard.press("Escape");
    await page.locator(".quick").waitFor({ state: "detached", timeout: 5000 });
  };
  const labels = (page) => page.locator(".quick .quick-item .quick-label").allInnerTexts();
  const itemFor = (page, name) => page.locator(".quick .quick-item", { has: page.locator(".quick-label", { hasText: name }) }).first();
  const tabs = (page) => page.locator(".tabs .tab .label").allTextContents();
  const waitTab = (page, text) => wait(`tab ${text}`, async () => (await tabs(page)).some((label) => label.includes(text)));

  // 1. Ctrl+P lists the folder's files, not node_modules or .git, and narrows as the user types.
  let input = await quickOpen(first);
  await wait("files listed", async () => (await labels(first)).some((text) => text.includes("alpha.ts")));
  await wait("the busy bar to end", async () => (await first.locator(".quick .quick-busy").count()) === 0);
  const all = (await labels(first)).join("\n");
  assert.ok(all.includes("README.md") && all.includes("main.tsx") && all.includes("todo.md"), all);
  assert.ok(!all.includes("ignored.js") && !all.includes("config"), `node_modules or .git listed:\n${all}`);
  await input.fill("ignored");
  await first.locator(".quick .quick-empty").waitFor({ timeout: 5000 });
  await input.fill("alp");
  const alpha = itemFor(first, "alpha.ts");
  await alpha.waitFor({ timeout: 5000 });
  assert.equal((await labels(first)).length, 1, "only alpha.ts matches alp");
  assert.match(await alpha.innerText(), /src/, "the folder is shown next to the name");
  assert.equal(await alpha.locator(".quick-highlight").allInnerTexts().then((parts) => parts.join("")), "alp", "the matched letters are highlighted");
  console.log("Ctrl+P lists the folder's files without node_modules and .git, and matches and highlights as you type");

  // 2. A match on the path, and initial letters.
  await input.fill("shell/main");
  await itemFor(first, "main.tsx").waitFor({ timeout: 5000 });
  await input.fill("sm");
  assert.ok((await labels(first)).some((text) => text.includes("main.tsx")), "initial letters of the path do not find main.tsx");
  console.log("a query with a slash matches the path");

  // 3. Enter opens the file in an editor tab.
  await input.fill("alpha");
  await itemFor(first, "alpha.ts").waitFor();
  await input.press("Enter");
  await waitTab(first, "alpha.ts");
  await first.locator(".editor-pane:not(.hidden) .cm-content").waitFor({ timeout: 10000 });
  assert.ok((await first.locator(".editor-pane:not(.hidden) .cm-content").innerText()).includes("line number 1"), "the file's text is shown");
  console.log("Enter opens the file in an editor tab");

  // 4. file:line jumps to the line.
  input = await quickOpen(first);
  await input.fill("alpha.ts:17");
  await itemFor(first, "alpha.ts").waitFor();
  await input.press("Enter");
  await wait("the cursor on line 17", async () => (await first.locator(".editor-pane:not(.hidden) .cm-activeLine").innerText()).includes("line number 17"));
  console.log("alpha.ts:17 jumps to line 17");

  // 5. Recently opened files come first when the box is empty.
  input = await quickOpen(first);
  await input.fill("readme");
  await itemFor(first, "README.md").waitFor();
  await input.press("Enter");
  await waitTab(first, "README.md");
  input = await quickOpen(first);
  await first.locator(".quick .quick-separator", { hasText: "recently opened" }).waitFor({ timeout: 5000 });
  const recent = await labels(first);
  assert.ok(recent[0].includes("README.md") && recent[1].includes("alpha.ts"), `recent order: ${recent.slice(0, 3)}`);
  await closeQuick(first);
  console.log("with an empty box the recently opened files are first, newest first");
  // Showing a file that is already open (here by Ctrl+P) moves it to the front too.
  input = await quickOpen(first);
  await input.fill("alpha");
  await itemFor(first, "alpha.ts").waitFor();
  await input.press("Enter");
  input = await quickOpen(first);
  await first.locator(".quick .quick-separator", { hasText: "recently opened" }).waitFor({ timeout: 5000 });
  const reshown = await labels(first);
  assert.ok(reshown[0].includes("alpha.ts") && reshown[1].includes("README.md"), `recent order after showing an open file: ${reshown.slice(0, 3)}`);
  await closeQuick(first);
  console.log("showing an open file moves it to the front of the recent files");

  // 5b. Opening a file while the terminal panel is maximised brings the editor back.
  await first.keyboard.press("Control+`");
  await first.locator("[data-terminal-action=maximize]").click();
  await first.locator(".workspace > .content").waitFor({ state: "hidden", timeout: 5000 });
  input = await quickOpen(first);
  await input.fill("readme");
  await itemFor(first, "README.md").waitFor();
  await input.press("Enter");
  await first.locator(".workspace > .content").waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await first.locator("[data-terminal-panel].maximized").count(), 0, "the panel stayed maximised");
  // Kill the terminal again: the Open in Terminal step below expects to start with none.
  await first.locator("[data-terminal-action=kill]").click();
  await wait("terminal killed", async () => (await first.locator("[data-terminal-panel] .terminal-tab").count()) === 0);
  console.log("opening a file un-maximises the terminal panel");

  // 6. A file made after the list was cached is found (the list is rebuilt on every open, the old one shown at once).
  await new Promise((r) => setTimeout(r, 2200));
  write(work, "src/latecomer.ts");
  input = await quickOpen(first);
  await input.fill("latecomer");
  await itemFor(first, "latecomer.ts").waitFor({ timeout: 15000 });
  await closeQuick(first);
  console.log("a file created later shows up");


// ---- the Explorer (sidebar file tree) ----
  const row = (page, name) => page.locator(`[data-explorer-path][data-explorer-name="${name}"]`);
  const rowNames = (page) => page.locator("[data-explorer-path]").evaluateAll((els) => els.map((el) => el.getAttribute("data-explorer-name")));
  const menuItem = (page, text) => page.locator(".menu .menu-item", { hasText: text }).first();
  const stubDialogs = (answer) =>
    sandbox.app.evaluate(({ dialog, shell }, response) => {
      dialog.showMessageBox = async () => ({ response, checkboxChecked: false });
      // Not the real Recycle Bin or Trash: a throwaway folder in a sandbox must not touch the OS's.
      shell.trashItem = async (file) => process.mainModule.require("node:fs").promises.rm(file, { recursive: true, force: true });
    }, answer);

  // 8a. The folder's children are the top level, folders first, without node_modules and .git; the open file is selected.
  await first.locator("[data-explorer]").waitFor({ timeout: 10000 });
  // alpha.ts was opened before, so its folder is already open (the active file's folders are revealed); latecomer.ts was
  // made while it was open and arrives through the watcher.
  await wait("the explorer rows", async () => (await rowNames(first)).includes("latecomer.ts"));
  const top = await rowNames(first);
  assert.deepEqual(top, ["notes", "src", "shell", "alpha.ts", "latecomer.ts", "README.md"], `top level: ${top}`);
  assert.equal(await first.locator("[data-explorer-path].selected").getAttribute("data-explorer-name"), "README.md", "the active file is highlighted");
  console.log("the Explorer lists the folder's children, folders first, without node_modules and .git, with the open file selected");

  // 8b. Folders open and close with a click, files open in an editor tab, and the highlight follows the active editor.
  await row(first, "src").click();
  await wait("src collapsed", async () => !(await rowNames(first)).includes("alpha.ts"));
  await row(first, "src").click();
  await wait("src expanded", async () => (await rowNames(first)).includes("alpha.ts"));
  await row(first, "shell").click();
  await wait("shell expanded", async () => (await rowNames(first)).includes("main.tsx"));
  await row(first, "main.tsx").click();
  await waitTab(first, "main.tsx");
  assert.equal(await first.locator("[data-explorer-path].selected").getAttribute("data-explorer-name"), "main.tsx");
  await row(first, "alpha.ts").click();
  await wait("alpha.ts tab in front", async () => (await first.locator(".tabs .tab.active .label").innerText()).includes("alpha.ts"));
  // Another tab in front moves the highlight (Ctrl+P is the quickest way to bring a file forward).
  input = await quickOpen(first);
  await input.fill("main.tsx");
  await itemFor(first, "main.tsx").waitFor();
  await input.press("Enter");
  await wait("the highlight follows the active editor", async () => (await first.locator("[data-explorer-path].selected").getAttribute("data-explorer-name")) === "main.tsx");
  console.log("a click expands a folder or opens a file, and the active editor's file is highlighted");

  // 8c. Live: files created and deleted outside the app appear and disappear.
  write(work, "src/live.ts");
  await wait("live.ts appears", async () => (await rowNames(first)).includes("live.ts"), 8000);
  fs.rmSync(path.join(work, "src", "live.ts"));
  await wait("live.ts disappears", async () => !(await rowNames(first)).includes("live.ts"), 8000);
  write(work, "notes/outside.md");
  console.log("the tree follows files created and removed on disk");

  // 8d. New File from the context menu: an inline box, Enter creates the file and opens it.
  await row(first, "notes").click({ button: "right" });
  await menuItem(first, "New File...").click();
  const nameBox = first.locator("[data-explorer-input]");
  // The box selects the old name a moment after it shows: text typed in between keeps the old extension.
  const renameBox = async () => {
    await nameBox.waitFor({ timeout: 5000 });
    await wait("the old name is selected", () => nameBox.evaluate((el) => el === document.activeElement && el.selectionStart < el.selectionEnd), 5000);
  };
  await nameBox.waitFor({ timeout: 5000 });
  await nameBox.fill("bad/name");
  await nameBox.press("Enter");
  assert.ok(await nameBox.isVisible(), "an invalid name keeps the box open");
  await nameBox.fill("fresh.md");
  await nameBox.press("Enter");
  await wait("fresh.md on disk", async () => fs.existsSync(path.join(work, "notes", "fresh.md")));
  await waitTab(first, "fresh.md");
  await wait("fresh.md in the tree", async () => (await rowNames(first)).includes("fresh.md"));
  console.log("New File... names a file inline, creates it and opens it");

  // 8e. Rename from the menu, and F2 with Escape to cancel.
  await row(first, "fresh.md").click({ button: "right" });
  await menuItem(first, "Rename...").click();
  await renameBox();
  await nameBox.fill("renamed.md");
  await nameBox.press("Enter");
  await wait("renamed on disk", async () => fs.existsSync(path.join(work, "notes", "renamed.md")) && !fs.existsSync(path.join(work, "notes", "fresh.md")));
  await wait("renamed in the tree", async () => (await rowNames(first)).includes("renamed.md") && !(await rowNames(first)).includes("fresh.md"));
  // A click on a file opens it but leaves the keyboard in the tree, so F2 and Delete go to the tree.
  await row(first, "renamed.md").click();
  await wait("the tree keeps the focus after a click", async () => first.evaluate(() => Boolean(document.activeElement?.closest(".explorer-body"))));
  await first.keyboard.press("F2");
  await nameBox.waitFor({ timeout: 5000 });
  await nameBox.press("Escape");
  await nameBox.waitFor({ state: "detached", timeout: 5000 });
  assert.ok(fs.existsSync(path.join(work, "notes", "renamed.md")));
  // The keyboard stays in the tree after Escape, and after a rename of the open file (whose tab reopens under the new name).
  assert.ok(await first.evaluate(() => Boolean(document.activeElement?.closest(".explorer-body"))), "focus left the tree after Escape");
  for (const [from, to] of [["renamed.md", "renamed2.md"], ["renamed2.md", "renamed.md"]]) {
    await first.keyboard.press("F2");
    await renameBox();
    await nameBox.fill(to);
    await nameBox.press("Enter");
    await wait(`${to} on disk`, async () => fs.existsSync(path.join(work, "notes", to)) && !fs.existsSync(path.join(work, "notes", from)));
    await wait(`${to} row selected`, async () => first.evaluate((name) => document.querySelector(".explorer-row.selected")?.textContent?.includes(name) ?? false, to));
    await wait("tab follows the keyboard rename", async () => (await tabs(first)).some((label) => label.trim() === to));
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.ok(await first.evaluate(() => Boolean(document.activeElement?.closest(".explorer-body"))), `focus left the tree after renaming to ${to}`);
  }
  // Renaming a folder that holds the active file keeps the keyboard and the selection on the folder.
  await row(first, "notes").click();
  for (const [from, to] of [["notes", "notes2"], ["notes2", "notes"]]) {
    const activeTab = () => first.evaluate(() => document.querySelector(".tabs .tab.active")?.getAttribute("data-panel-tab") ?? "");
    const tabBefore = await activeTab();
    await first.keyboard.press("F2");
    await renameBox();
    await nameBox.fill(to);
    await nameBox.press("Enter");
    await wait(`folder ${to} on disk`, async () => fs.existsSync(path.join(work, to)) && !fs.existsSync(path.join(work, from)));
    // The tab reopens under the new folder: renamed.md is active again, under a new tab id (other tabs may be briefly active).
    const activeLabel = () => first.evaluate(() => document.querySelector(".tabs .tab.active")?.textContent?.trim() ?? "");
    await wait("tab follows the folder rename", async () => (await activeTab()) !== tabBefore && (await activeLabel()).includes("renamed.md"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(await first.evaluate(() => Boolean(document.activeElement?.closest(".explorer-body"))), `focus left the tree after renaming the folder to ${to}`);
    assert.equal(await first.evaluate(() => document.querySelector(".explorer-row.selected")?.getAttribute("data-explorer-name")), to, "selection left the renamed folder");
  }
  // A collapsed folder holding the active file, renamed: once the hold is over, the next key still moves from the folder (the
  // active file is not revealed again, which would open the folder and move the selection).
  await wait("notes open to rename", async () => (await rowNames(first)).includes("renamed.md") || ((await row(first, "notes").click(), false)));
  await row(first, "renamed.md").click();
  await wait("renamed.md active", async () => (await first.evaluate(() => document.querySelector(".tabs .tab.active")?.textContent?.trim() ?? "")).includes("renamed.md"));
  // Left selects the folder, Left again folds it: the active file is under a folded, selected folder.
  await first.keyboard.press("ArrowLeft");
  await first.keyboard.press("ArrowLeft");
  await wait("notes folded", async () => !(await rowNames(first)).includes("renamed.md"));
  const activeTab2 = () => first.evaluate(() => document.querySelector(".tabs .tab.active")?.getAttribute("data-panel-tab") ?? "");
  const activeLabel2 = () => first.evaluate(() => document.querySelector(".tabs .tab.active")?.textContent?.trim() ?? "");
  const tabBeforeHold = await activeTab2();
  await first.keyboard.press("F2");
  await renameBox();
  await nameBox.fill("notes2");
  await nameBox.press("Enter");
  await wait("folder notes2 on disk", async () => fs.existsSync(path.join(work, "notes2")) && !fs.existsSync(path.join(work, "notes")));
  // The tab reopens under the new folder (a new tab id, same label).
  await wait("tab reopened", async () => (await activeTab2()) !== tabBeforeHold && (await activeLabel2()).includes("renamed.md"));
  // P8-1: with no tab switch, once the hold is over the next key still moves from the folder (the active file is not revealed).
  await new Promise((resolve) => setTimeout(resolve, 3800));
  await first.keyboard.press("ArrowDown");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.notEqual(await first.evaluate(() => document.querySelector(".explorer-row.selected")?.getAttribute("data-explorer-name")), "renamed.md", "the active file was revealed after the hold");
  assert.ok(!(await rowNames(first)).includes("renamed.md"), "the folder opened itself after the hold");
  // A tab switched to during a hold is revealed once the hold ends.
  await row(first, "notes2").click();
  await wait("notes2 open", async () => (await rowNames(first)).includes("renamed.md"));
  await first.keyboard.press("ArrowLeft");
  await wait("notes2 folded", async () => !(await rowNames(first)).includes("renamed.md"));
  await first.keyboard.press("F2");
  await renameBox();
  await nameBox.fill("notes3");
  await nameBox.press("Enter");
  await wait("folder notes3 on disk", async () => fs.existsSync(path.join(work, "notes3")) && !fs.existsSync(path.join(work, "notes2")));
  await first.locator(".tabs .tab", { hasText: "README.md" }).first().click();
  await wait("README.md selected after the hold", async () => (await first.evaluate(() => document.querySelector(".explorer-row.selected")?.getAttribute("data-explorer-name"))) === "README.md");
  assert.ok(!(await rowNames(first)).includes("renamed.md"), "the renamed folder expanded by itself");
  await row(first, "notes3").click();
  await first.keyboard.press("F2");
  await renameBox();
  await nameBox.fill("notes");
  await nameBox.press("Enter");
  await wait("folder notes back on disk", async () => fs.existsSync(path.join(work, "notes")) && !fs.existsSync(path.join(work, "notes3")));
  await wait("notes open again", async () => (await rowNames(first)).includes("renamed.md") || ((await row(first, "notes").click(), false)));
  console.log("Rename... and F2 work, and Escape cancels");

  // 8f. Delete: a declined confirmation keeps the file; a confirmed one moves it to the trash (stubbed here).
  await stubDialogs(1);
  await row(first, "renamed.md").click({ button: "right" });
  await menuItem(first, "Delete").click();
  await first.waitForTimeout(500);
  assert.ok(fs.existsSync(path.join(work, "notes", "renamed.md")), "Cancel kept the file");
  await stubDialogs(0);
  await row(first, "renamed.md").click();
  await first.keyboard.press("Delete");
  await wait("deleted from disk", async () => !fs.existsSync(path.join(work, "notes", "renamed.md")));
  await wait("gone from the tree", async () => !(await rowNames(first)).includes("renamed.md"));
  console.log("Delete asks first and moves the file to the trash");

  // 8f2. A folder collapsed is not watched: what appeared in it meanwhile is there when it opens again.
  await row(first, "notes").click();
  await wait("notes collapsed", async () => !(await rowNames(first)).includes("todo.md"));
  write(work, "notes/while-collapsed.md");
  await row(first, "notes").click();
  await wait("the file made while collapsed", async () => (await rowNames(first)).includes("while-collapsed.md"));
  fs.rmSync(path.join(work, "notes", "while-collapsed.md"));
  await wait("it goes again", async () => !(await rowNames(first)).includes("while-collapsed.md"));
  console.log("a folder collapsed and opened again lists what changed meanwhile");

  // 8f3. Folding the Explorer section stays folded when the active editor changes.
  const header = first.locator("[data-explorer-header]");
  await header.click();
  await wait("section folded", async () => (await header.getAttribute("aria-expanded")) === "false");
  await first.locator(".tabs .tab", { hasText: "alpha.ts" }).first().click();
  await first.waitForTimeout(500);
  assert.equal(await header.getAttribute("aria-expanded"), "false", "a tab switch unfolded the Explorer");
  await header.click();
  await wait("section unfolded", async () => (await header.getAttribute("aria-expanded")) === "true");
  console.log("a folded Explorer stays folded when another tab comes to the front");

  // 8f4. Renaming a file that is open in a tab: the tab follows it, and saving does not bring the old file back.
  write(work, "notes/open-me.md", "start\n");
  await wait("open-me row", async () => (await rowNames(first)).includes("open-me.md"));
  await row(first, "open-me.md").click();
  await waitTab(first, "open-me.md");
  await row(first, "open-me.md").click({ button: "right" });
  await menuItem(first, "Rename...").click();
  await renameBox();
  await nameBox.fill("moved.md");
  await nameBox.press("Enter");
  await wait("tab follows the rename", async () => {
    const labels = await tabs(first);
    return labels.some((label) => label.trim() === "moved.md") && !labels.some((label) => label.trim() === "open-me.md");
  });
  await first.locator(".tabs .tab", { hasText: "moved.md" }).first().click();
  await first.locator(".editor-pane .cm-content >> visible=true").first().click();
  await first.keyboard.type("EDIT");
  await first.keyboard.press(mod === "Meta" ? "Meta+S" : "Control+S");
  await wait("saved under the new name", async () => fs.readFileSync(path.join(work, "notes", "moved.md"), "utf8").includes("EDIT"));
  assert.ok(!fs.existsSync(path.join(work, "notes", "open-me.md")), "the old file came back");
  fs.rmSync(path.join(work, "notes", "moved.md"));
  await wait("moved.md gone", async () => !(await rowNames(first)).includes("moved.md"));
  console.log("an open file that is renamed keeps its tab, and saving writes the new file");

  // 8f5. Renaming a folder with a file two levels below it open (an editor watcher on the file's folder must not block it).
  write(work, "deepdir/inner/deep.md", "deep");
  await wait("deepdir row", async () => (await rowNames(first)).includes("deepdir"));
  let box = await quickOpen(first);
  await box.fill("deep.md");
  await wait("deep.md listed", async () => (await labels(first)).some((l) => l.startsWith("deep.md")));
  await first.keyboard.press("Enter");
  await waitTab(first, "deep.md");
  // The open file is revealed, so both folders are open: the rename has open folders to carry over.
  await wait("deep.md revealed in the tree", async () => (await rowNames(first)).includes("deep.md"));
  await row(first, "deepdir").click({ button: "right" });
  await menuItem(first, "Rename...").click();
  await renameBox();
  await nameBox.fill("deeper");
  await nameBox.press("Enter");
  await wait("folder renamed on disk", async () => fs.existsSync(path.join(work, "deeper", "inner", "deep.md")) && !fs.existsSync(path.join(work, "deepdir")));
  await wait("tab follows the folder rename", async () => (await tabs(first)).some((label) => label.trim() === "deep.md"));
  await wait("the renamed folder stays open", async () => (await rowNames(first)).includes("inner") && (await rowNames(first)).includes("deep.md"));
  // Collapse it first: an open folder is watched, and on Windows a watched folder can't be removed.
  await row(first, "deeper").click();
  await wait("deeper collapsed", async () => !(await rowNames(first)).includes("inner"));
  fs.rmSync(path.join(work, "deeper"), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await wait("deeper gone", async () => !(await rowNames(first)).includes("deeper"));
  console.log("a folder can be renamed while a file below it is open, and the tab follows");

  // 8f6. Go to File narrows from the previous query only when the new one extends it (Backspace over an s widens again).
  write(work, "tonly.md", "t");
  await wait("tonly row", async () => (await rowNames(first)).includes("tonly.md"));
  box = await quickOpen(first);
  await box.fill("ts");
  await wait("ts listed", async () => (await labels(first)).some((l) => l.startsWith("alpha.ts")));
  await box.press("Backspace");
  await wait("t widens", async () => (await labels(first)).some((l) => l.startsWith("tonly.md")));
  await box.fill("");
  await box.fill("readme");
  await wait("readme found after a query with an s", async () => (await labels(first)).some((l) => l.startsWith("README.md")));
  await closeQuick(first);
  fs.rmSync(path.join(work, "tonly.md"));
  console.log("Go to File does not lose files after Backspace over an s");

  // 8g. Keyboard: arrows move, Right opens a folder, Left closes it, Enter on a file opens it.
  await row(first, "notes").click();
  await first.keyboard.press("ArrowLeft");
  await wait("notes collapsed", async () => !(await rowNames(first)).includes("todo.md"));
  await first.keyboard.press("ArrowRight");
  await wait("notes expanded", async () => (await rowNames(first)).includes("todo.md"));
  await first.keyboard.press("ArrowDown");
  assert.equal(await first.locator("[data-explorer-path].selected").getAttribute("data-explorer-name"), "outside.md");
  await first.keyboard.press("ArrowDown");
  await first.keyboard.press("Enter");
  await waitTab(first, "todo.md");
  console.log("the arrow keys, Enter and F2 drive the tree");

  // 8h. Copy Relative Path puts the path on the clipboard.
  const savedClipboard = await sandbox.app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await row(first, "todo.md").click({ button: "right" });
    await menuItem(first, "Copy Relative Path").click();
    await wait("clipboard", async () => (await sandbox.app.evaluate(({ clipboard }) => clipboard.readText())) === "notes/todo.md");
    await row(first, "todo.md").click({ button: "right" });
    await menuItem(first, "Copy Path").click();
    await wait("clipboard path", async () => (await sandbox.app.evaluate(({ clipboard }) => clipboard.readText())) === path.join(work, "notes", "todo.md"));
  } finally {
    await sandbox.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), savedClipboard);
  }
  console.log("Copy Path and Copy Relative Path fill the clipboard");

  // 8h2. Open in Terminal opens the terminal panel with a shell (the terminal is killed again; the panel closes with it).
  const before = (await tabs(first)).length;
  await row(first, "notes").click({ button: "right" });
  await menuItem(first, "Open in Terminal").click();
  await wait("a terminal in the panel", async () => (await first.locator("[data-terminal-panel] .terminal-tab").count()) === 1 && (await first.locator(".terminal-pane:not(.hidden)").count()) === 1);
  assert.equal((await tabs(first)).length, before, "a terminal is not an editor tab");
  await first.locator("[data-terminal-action=kill]").click();
  await wait("the terminal panel closed", async () => (await first.locator("[data-terminal-panel]").isVisible()) === false);
  console.log("Open in Terminal opens a terminal in the panel");

  // 8i. The section's open state and the open folders are kept: close the section, restart, come back as left.
  await first.locator("[data-explorer-header]").click();
  await first.locator("[data-explorer-path]").first().waitFor({ state: "detached", timeout: 5000 });
  await first.waitForTimeout(500);
  await sandbox.app.close();
  sandbox.app = undefined;
  first = await sandbox.launch();
  await first.locator("[data-explorer-header]").waitFor({ timeout: 10000 });
  assert.equal(await first.locator("[data-explorer-header]").getAttribute("aria-expanded"), "false", "the closed section stays closed");
  await first.locator("[data-explorer-header]").click();
  await wait("notes and src still open", async () => {
    const names = await rowNames(first);
    return names.includes("todo.md") && names.includes("alpha.ts") && names.includes("main.tsx");
  });
  console.log("the section's state and the open folders come back after a restart");

  // 7. A workspace of two folders: the folder name prefixes the description, and both folders' files are listed.
  await sandbox.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, work2);
  await first.locator("[data-folder-header]").click();
  await first.locator(".quick .quick-item", { hasText: "Add Folder to Workspace..." }).first().click();
  await wait("two folders", async () => (await sandbox.app.evaluate(() => globalThis.__argusDesktopWindows())).some((w) => w.folders.length === 2));
  input = await quickOpen(first);
  await input.fill("beta");
  const beta = itemFor(first, "beta.ts");
  await beta.waitFor({ timeout: 15000 });
  assert.match(await beta.innerText(), /work2\/src/, "the folder name prefixes the path in a workspace");
  await input.fill("alpha");
  const inFirst = itemFor(first, "alpha.ts");
  await inFirst.waitFor({ timeout: 5000 });
  assert.match(await inFirst.innerText(), /work\/src/);
  await closeQuick(first);
  console.log("in a workspace both folders' files are listed, prefixed with the folder name");
  // The Explorer then has a root row for each folder, opened.
  await wait("two root rows", async () => (await first.locator("[data-explorer-path][data-explorer-name]").evaluateAll((els) => els.map((el) => el.getAttribute("data-explorer-name")))).filter((n) => n === "work" || n === "work2").length === 2);
  await wait("work2's root open with its files", async () => first.evaluate((dir) => {
    const norm = (value) => String(value).split(String.fromCharCode(92)).join("/").toLowerCase();
    const root = [...document.querySelectorAll("[data-explorer-path]")].find((el) => norm(el.getAttribute("data-explorer-path")) === norm(dir));
    const child = [...document.querySelectorAll("[data-explorer-path]")].some((el) => norm(el.getAttribute("data-explorer-path")).startsWith(norm(dir) + "/"));
    return Boolean(root) && child;
  }, work2));
  console.log("in a workspace the Explorer has one root per folder");

  // 8. A window with no folder: a hint to open one.
  const known = new Set(sandbox.app.windows());
  await sandbox.app.evaluate(() => globalThis.__argusDesktopNewWindow());
  const empty = await wait("a window without a folder", async () => sandbox.app.windows().find((page) => !known.has(page) && !page.isClosed()));
  await empty.waitForSelector("[data-start-screen]", { timeout: 30000 });
  await empty.bringToFront();
  await empty.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await empty.keyboard.press(`${mod}+P`);
  await empty.locator(".quick .quick-item", { hasText: "Open a folder to search all its files" }).first().waitFor({ timeout: 10000 });
  await empty.keyboard.press("Escape");
  console.log("with no folder open Ctrl+P shows a hint to open one");
  await empty.locator("[data-explorer-empty]").waitFor({ timeout: 5000 });
  assert.ok(await empty.locator('[data-explorer-empty] [data-command="explorer.openFolder"]').isVisible(), "the Explorer offers Open Folder");
  console.log("with no folder open the Explorer offers an Open Folder button");
});
