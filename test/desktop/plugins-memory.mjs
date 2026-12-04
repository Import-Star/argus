// `npm run test:desktop:plugins`, part 1: the memory plugin (plugins/memory, unchanged, built into the sandbox) in the
// real app on throwaway state. Its Memory tab lists a fixture memory; Edit opens the file in an editor tab; typing and
// Ctrl+S save it; back on the Memory tab the new text shows. Run `npm run compile` first.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, mod, shortcut, windowLog } from "./harness.mjs";
import { installPlugin, missing, pageHelpers } from "./pluginKit.mjs";

const reason = missing("memory");
if (reason) {
  console.log(`SKIP memory plugin test: ${reason}`);
  process.exit(0);
}
const started = Date.now();
const sandbox = createSandbox("plugin-memory", { deadlineMs: Number(process.env.PLUGIN_DEADLINE_MS) || 120000 });
sandbox.expectDaemon = false;
sandbox.env.ARGUS_DESKTOP_EVENT_PROBE = "1";

await sandbox.run(async ({ home, userData, work }) => {
  installPlugin(sandbox, "memory");
  const memoryDir = path.join(home, ".claude", "projects", "proj-one", "memory");
  fs.mkdirSync(memoryDir, { recursive: true });
  const topic = path.join(memoryDir, "feedback_tabs.md");
  fs.writeFileSync(topic, "---\nname: Tabs rule\ndescription: original description\ntype: feedback\n---\n\nUse tabs.\n");
  fs.writeFileSync(path.join(memoryDir, "MEMORY.md"), "- [Tabs rule](feedback_tabs.md) - original description\n");

  const win = await sandbox.launch();
  await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  const page = pageHelpers(win, sandbox);

  await page.boardTab("Memory");
  const row = page.board().locator('[data-row="feedback_tabs.md"]');
  await row.waitFor({ timeout: 15000 });
  assert.ok((await row.innerText()).includes("original description"));
  console.log("the Memory tab lists the fixture memory");

  await row.hover();
  await row.locator("[data-open]").click();
  await page.tab("feedback_tabs.md").first().waitFor({ timeout: 10000 });
  const editor = win.locator(".editor-pane:not(.hidden) .cm-content");
  await editor.waitFor({ timeout: 5000 });
  assert.ok((await editor.innerText()).includes("original description"));
  console.log("Edit opened the memory file in an editor tab");

  // The description is the third line of the front matter.
  await editor.click();
  await win.keyboard.press("Control+Home");
  await win.keyboard.press("ArrowDown");
  await win.keyboard.press("ArrowDown");
  await win.keyboard.press("End");
  await win.keyboard.type(" EDITED");
  await shortcut(sandbox.app, "S", [mod]);
  await page.waitFor(() => fs.readFileSync(topic, "utf8").includes("original description EDITED"), "the memory file was not saved");
  assert.ok(windowLog(userData).includes("probe: save feedback_tabs.md"), "onDidSaveTextDocument did not reach the extension host");

  await page.tab("Control Center").first().click();
  await row.waitFor({ timeout: 10000 });
  await page.waitFor(async () => (await row.innerText()).includes("original description EDITED"), "the Memory tab did not refresh after the save", 15000);
  console.log("after the save the Memory tab shows the edited description");
  console.log(`plugin memory test done in ${Math.round((Date.now() - started) / 1000)}s`);
});
