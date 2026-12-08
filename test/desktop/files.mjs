// `npm run test:desktop:files`: Go to File (Ctrl/Cmd+P) in the real app on throwaway state. Ctrl+P lists the files of the
// folder (not node_modules), matches by name and path, highlights the letters, opens the chosen file in an editor tab,
// jumps to a line with file:line, shows recently opened files first when the box is empty, finds a file made after the
// list was cached, prefixes the folder name in a workspace of two folders, and in a window with no folder shows a hint.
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

  const first = await sandbox.launch();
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

  // 6. A file made after the list was cached is found (the list is rebuilt on every open, the old one shown at once).
  await new Promise((r) => setTimeout(r, 2200));
  write(work, "src/latecomer.ts");
  input = await quickOpen(first);
  await input.fill("latecomer");
  await itemFor(first, "latecomer.ts").waitFor({ timeout: 15000 });
  await closeQuick(first);
  console.log("a file created later shows up");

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
});
