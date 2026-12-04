// `npm run test:desktop:editor`: the editor milestone, in the real app on throwaway state. Opens a file with Open File
// from the palette (the native dialogs are replaced in the main process, so nothing waits for a click), types, saves
// with Ctrl+S and checks the file and the events an extension is told (the event probe logs them), the dirty-close
// prompt with Cancel / Don't Save / Save, reopening a file focusing its tab, a change on disk reloading a clean tab,
// workbench.action.openSettingsJson opening userData/settings.json in the editor, and the tabs coming back after a restart.
// Not part of `npm test` (needs the Electron binary and a display). Run `npm run compile` first.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, mod, shortcut, windowLog } from "./harness.mjs";

const started = Date.now();
const sandbox = createSandbox("editor", { deadlineMs: Number(process.env.EDITOR_DEADLINE_MS) || 120000 });
// This run never starts a chat, so no daemon is expected (the harness would otherwise complain it never wrote its file).
sandbox.expectDaemon = false;
sandbox.env.ARGUS_DESKTOP_EVENT_PROBE = "1";

await sandbox.run(async ({ userData, work }) => {
  const notes = path.join(work, "notes.md");
  const other = path.join(work, "data.json");
  fs.writeFileSync(notes, "# Title\n\nSome **text** here.\n");
  fs.writeFileSync(other, '{\n  "a": 1\n}\n');

  const win = await sandbox.launch();
  await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  const probe = () => windowLog(userData).split(/\r?\n/).filter((line) => line.includes("probe: "));
  const probeHas = async (text, timeout = 8000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (probe().some((line) => line.includes(text))) {
        return;
      }
      await win.waitForTimeout(100);
    }
    assert.fail(`the extension was never told "${text}"; probe log:\n${probe().join("\n")}`);
  };
  const editorText = () => win.locator(".editor-pane:not(.hidden) .cm-content").innerText();
  const tab = (label) => win.locator(".tabs .tab", { hasText: label });
  const waitFor = async (check, message, timeout = 8000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await check()) {
        return;
      }
      await win.waitForTimeout(100);
    }
    assert.fail(message);
  };

  // The native dialogs, answered by the test.
  await sandbox.app.evaluate(({ dialog }, files) => {
    globalThis.__editorTest = { open: files, response: 0, boxes: [] };
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: globalThis.__editorTest.open });
    dialog.showMessageBox = async (...args) => {
      globalThis.__editorTest.boxes.push(args.at(-1).message);
      return { response: globalThis.__editorTest.response };
    };
  }, [notes]);
  const setResponse = (response) => sandbox.app.evaluate((_electron, value) => void (globalThis.__editorTest.response = value), response);
  const boxes = () => sandbox.app.evaluate(() => globalThis.__editorTest.boxes);
  const setOpen = (files) => sandbox.app.evaluate((_electron, value) => void (globalThis.__editorTest.open = value), files);

  const runPalette = async (title) => {
    await shortcut(sandbox.app, "P", [mod, "Shift"]);
    const input = win.locator(".quick .quick-input");
    await input.waitFor({ timeout: 5000 });
    await input.fill(title);
    const item = win.locator(".quick .quick-item", { hasText: title }).first();
    await item.waitFor({ timeout: 5000 });
    await item.click();
  };

  // 1. Open File from the palette.
  await runPalette("Open File");
  await tab("notes.md").first().waitFor({ timeout: 10000 });
  await win.locator(".editor-pane:not(.hidden) .cm-content").waitFor({ timeout: 5000 });
  assert.ok((await editorText()).includes("Some **text** here."), "the file's text is shown");
  assert.ok((await win.locator(".editor-pane:not(.hidden) .cm-line span").count()) > 0, "markdown is highlighted");
  // The app follows the OS theme, and a CI runner is light: ask for dark so the check does not depend on the machine.
  await sandbox.app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = "dark";
  });
  await win.waitForFunction(() => getComputedStyle(document.querySelector(".editor-pane:not(.hidden) .cm-editor")).backgroundColor === "rgb(31, 31, 31)", undefined, { timeout: 5000 }).catch(() => {});
  const background = await win.locator(".editor-pane:not(.hidden) .cm-editor").evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.equal(background, "rgb(31, 31, 31)", "the editor takes the dark theme's background");
  await probeHas("probe: open notes.md markdown");
  await probeHas("probe: active notes.md");
  console.log("Open File opened notes.md in an editor tab, highlighted, themed; the extension saw open and active");

  // Reopening the same file focuses its tab instead of adding one.
  await tab("Control Center").first().click();
  await probeHas("probe: active none");
  await runPalette("Open File");
  await waitFor(async () => (await tab("notes.md").first().getAttribute("class"))?.includes("active"), "reopening did not focus the tab");
  assert.equal(await tab("notes.md").count(), 1);
  console.log("reopening the same file focused its tab; activeTextEditor was none while the board was shown");

  // 2. Type, see the dirty marker and the change events with ranges.
  await win.locator(".editor-pane:not(.hidden) .cm-content").click();
  await win.keyboard.press("Control+End");
  await win.keyboard.type(" typed");
  await win.locator(".tabs .tab .close.dirty").first().waitFor({ timeout: 5000 });
  await probeHas('"d"]]');
  assert.ok(probe().some((line) => /probe: selection notes\.md/.test(line)), "selection events reached the extension");
  console.log("typing marks the tab dirty; every keystroke reached the extension as a change with a range");

  // 3. Ctrl+S writes the file atomically and onDidSaveTextDocument fires.
  await shortcut(sandbox.app, "S", [mod]);
  await waitFor(() => fs.readFileSync(notes, "utf8").endsWith("here.\n typed"), `the file was not saved: ${JSON.stringify(fs.readFileSync(notes, "utf8"))}`);
  await win.locator(".tabs .tab .close.dirty").first().waitFor({ state: "detached", timeout: 5000 });
  await probeHas("probe: save notes.md dirty=false");
  assert.deepEqual(fs.readdirSync(work).filter((name) => name.includes("tmp")), [], "a temporary file was left behind");
  console.log("Ctrl+S saved the file, cleared the marker and fired onDidSaveTextDocument");

  // 4. A dirty tab asks before it closes: Cancel keeps it, Don't Save drops the edit.
  await win.locator(".editor-pane:not(.hidden) .cm-content").click();
  await win.keyboard.press("Control+End");
  await win.keyboard.type("X");
  await win.locator(".tabs .tab .close.dirty").first().waitFor({ timeout: 5000 });
  await setResponse(2);
  await tab("notes.md").first().locator(".close").click();
  await waitFor(async () => (await boxes()).length === 1, "no prompt for a dirty tab");
  assert.ok((await boxes())[0].includes("notes.md"));
  await win.waitForTimeout(300);
  assert.equal(await tab("notes.md").count(), 1, "Cancel kept the tab");
  await setResponse(1);
  await tab("notes.md").first().locator(".close").click();
  await tab("notes.md").first().waitFor({ state: "detached", timeout: 5000 });
  assert.ok(!fs.readFileSync(notes, "utf8").includes("X"), "Don't Save wrote the edit");
  await probeHas("probe: close notes.md");
  console.log("closing a dirty tab asks; Cancel kept it, Don't Save closed it and left the file alone");

  // Save from the prompt, using Ctrl+W.
  await runPalette("Open File");
  await tab("notes.md").first().waitFor({ timeout: 10000 });
  await win.locator(".editor-pane:not(.hidden) .cm-content").click();
  await win.keyboard.press("Control+End");
  await win.keyboard.type("Y");
  await win.locator(".tabs .tab .close.dirty").first().waitFor({ timeout: 5000 });
  await setResponse(0);
  await shortcut(sandbox.app, "W", [mod]);
  await tab("notes.md").first().waitFor({ state: "detached", timeout: 5000 });
  assert.ok(fs.readFileSync(notes, "utf8").endsWith(" typedY"), `Save from the prompt: ${JSON.stringify(fs.readFileSync(notes, "utf8"))}`);
  console.log("Save in the close prompt (Ctrl+W) wrote the file and closed the tab");

  // 5. A clean tab follows the file on disk.
  await runPalette("Open File");
  await tab("notes.md").first().waitFor({ timeout: 10000 });
  fs.writeFileSync(notes, "changed outside\n");
  await waitFor(async () => (await editorText()).includes("changed outside"), "the clean tab did not reload from disk", 10000);
  await probeHas('probe: change notes.md');
  assert.equal(await win.locator(".tabs .tab .close.dirty").count(), 0, "a reload must not mark the tab dirty");
  console.log("a change on disk reloaded the clean tab");

  // 6. A second file, then settings.json from the VS Code command.
  await setOpen([other]);
  await runPalette("Open File");
  await tab("data.json").first().waitFor({ timeout: 10000 });
  await probeHas("probe: open data.json json");
  await win.evaluate(() => window.argusShell.send({ kind: "event", name: "command.run", params: { command: "workbench.action.openSettingsJson", args: [] } }));
  await tab("settings.json").first().waitFor({ timeout: 10000 });
  await waitFor(async () => (await editorText()).includes("backgroundIdleMinutes"), "settings.json did not open in the editor");
  await probeHas("probe: open settings.json jsonc");
  console.log("workbench.action.openSettingsJson opened userData/settings.json in the editor");

  // Quitting with an unsaved edit asks first; Cancel keeps the app running with the edit.
  await tab("data.json").first().click();
  await win.locator(".editor-pane:not(.hidden) .cm-content").click();
  await win.keyboard.press("Control+End");
  await win.keyboard.type("UNSAVED");
  await win.locator(".tabs .tab .close.dirty").first().waitFor({ timeout: 5000 });
  const asked = (await boxes()).length;
  await setResponse(2);
  await sandbox.app.evaluate(({ app }) => app.quit());
  await waitFor(async () => (await boxes()).length > asked, "quitting with an unsaved tab did not ask");
  await win.waitForTimeout(500);
  assert.equal(await win.locator(".tabs .tab .close.dirty").count(), 1, "Cancel on quit kept the window and its unsaved edit");
  assert.ok((await boxes()).at(-1).includes("data.json"), "the prompt names the file");
  await setResponse(1);
  await tab("data.json").first().locator(".close").click();
  await tab("data.json").first().waitFor({ state: "detached", timeout: 5000 });
  assert.ok(!fs.readFileSync(other, "utf8").includes("UNSAVED"), "Don't Save left the file alone");
  await setOpen([other]);
  await runPalette("Open File");
  await tab("data.json").first().waitFor({ timeout: 10000 });
  console.log("quit with an unsaved tab asked; Cancel kept the app and the edit");

  // 7. The editor tabs are in the saved layout and come back after a restart.
  await win.waitForTimeout(1300);
  await sandbox.app.close();
  sandbox.app = undefined;
  const layoutDir = path.join(userData, "layouts");
  const layout = JSON.parse(fs.readFileSync(path.join(layoutDir, fs.readdirSync(layoutDir).find((file) => file.endsWith(".json"))), "utf8"));
  const editors = layout.tabs.filter((entry) => entry.kind === "editor");
  assert.deepEqual(editors.map((entry) => entry.title).sort(), ["data.json", "notes.md", "settings.json"]);
  const again = await sandbox.launch();
  for (const title of ["notes.md", "data.json", "settings.json"]) {
    await again.locator(".tabs .tab", { hasText: title }).first().waitFor({ timeout: 15000 });
  }
  await again.locator(".tabs .tab", { hasText: "data.json" }).first().click();
  await again.locator(".editor-pane:not(.hidden) .cm-content", { hasText: '"a": 1' }).waitFor({ timeout: 10000 });
  console.log("after a restart the editor tabs came back with their files");

  console.log(`editor test took ${((Date.now() - started) / 1000).toFixed(1)}s`);
});
