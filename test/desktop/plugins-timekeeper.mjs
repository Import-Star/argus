// `npm run test:desktop:plugins`, part 3: the argus-timekeeper plugin (unchanged, copied into the sandbox) against a
// FAKE Hub on a random local port. Its hubUrl setting points at the fake, the folder is mapped to a fake client, and
// the app runs on a temp HOME and userData, so nothing reaches hub.importstar.co, port 3000, the real Credential
// Manager or the real secrets. Checks: the status bar item, the menu and its commands (set kind, set token), typing
// in an editor tab counting as editing activity (the entry it posts says hands-on), the token landing in the app's
// secret store (encrypted), and the session link in the chat Details pane. Run `npm run compile` first.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, mod, shortcut } from "./harness.mjs";
import { installPlugin, missing, pageHelpers, setPluginConfig, startFakeHub } from "./pluginKit.mjs";

const reason = missing("timekeeper");
if (reason) {
  console.log(`SKIP timekeeper plugin test: ${reason}`);
  process.exit(0);
}
const started = Date.now();
const titles = ["Timekeeper fixture session"];
const sandbox = createSandbox("plugin-timekeeper", { titles, deadlineMs: Number(process.env.PLUGIN_DEADLINE_MS) || 150000 });
sandbox.env.ARGUS_DESKTOP_EVENT_PROBE = "1";
const hub = await startFakeHub();

await sandbox.run(async ({ userData, work }) => {
  try {
    installPlugin(sandbox, "timekeeper");
    setPluginConfig(sandbox, {
      timekeeper: { hubUrl: hub.url, minSegmentSeconds: 0, folders: { [work]: { clientId: 7, project: "Fake project", label: "FakeCo" } } }
    });
    const file = path.join(work, "notes.txt");
    fs.writeFileSync(file, "hello\n");

    const win = await sandbox.launch();
    await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
    const page = pageHelpers(win, sandbox);
    const item = (text) => win.locator(".statusbar .status-item", { hasText: text });
    const runPalette = async (title) => {
      await shortcut(sandbox.app, "P", [mod, "Shift"]);
      const input = win.locator(".quick .quick-input");
      await input.waitFor({ timeout: 5000 });
      await input.fill(title);
      const entry = win.locator(".quick .quick-item", { hasText: title }).first();
      await entry.waitFor({ timeout: 5000 });
      await entry.click();
    };
    const pick = async (label) => {
      const entry = win.locator(".quick .quick-item", { hasText: label }).first();
      await entry.waitFor({ timeout: 10000 });
      await entry.click();
    };

    // 1. Status bar item.
    // The fixture session's prompt (its folder is mapped) already counts as activity, so the item shows the client.
    await item("FakeCo").first().waitFor({ timeout: 30000 });
    await sandbox.app.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
    }, [file]);
    await runPalette("Open File");
    await page.tab("notes.txt").first().waitFor({ timeout: 10000 });
    console.log("the timekeeper status bar item shows the mapped client; the editor opened");

    // 2. Typing is editing activity: a guessed kind of hands-on needs an edit signal (reading alone says reviewing).
    const editor = win.locator(".editor-pane:not(.hidden) .cm-content");
    await editor.click();
    await win.keyboard.press("Control+End");
    await win.keyboard.type("typed text");
    await win.waitForTimeout(500);
    // Save so the script ends with no dirty tab (a dirty tab makes quitting ask).
    await win.keyboard.press(`${mod}+S`);
    await page.waitFor(() => fs.readFileSync(file, "utf8").includes("typed text"), "notes.txt was not saved", 10000);

    // 3. The menu from the status bar item; "Set what I'm doing" closes the block and posts it to the fake Hub.
    await item("FakeCo").first().click();
    await pick("Set what I'm doing");
    await pick("Guess from activity");
    await page.waitFor(() => hub.requests.some((r) => r.method === "POST" && r.url === "/api/time/entries"), "no time entry reached the fake Hub", 15000);
    const entry = hub.requests.find((r) => r.method === "POST" && r.url === "/api/time/entries").body;
    assert.equal(entry.client_id, 7);
    assert.equal(entry.project, "Fake project");
    assert.equal(entry.source, "me");
    assert.equal(entry.kind, "hands_on", `typing in an editor tab was not counted as editing: ${JSON.stringify(entry)}`);
    console.log(`the menu command closed the block and the fake Hub got the entry (${entry.kind}, client ${entry.client_id})`);

    // 4. Set Hub access token: two input boxes, then the token is in the app's secret store, encrypted.
    await item("FakeCo").or(item("Not tracking")).first().click();
    await pick("Set Hub access token");
    const input = win.locator(".quick .quick-input");
    await input.waitFor({ timeout: 5000 });
    await input.fill("test-client-id.access");
    await win.keyboard.press("Enter");
    await page.waitFor(async () => (await win.locator(".quick .quick-input").getAttribute("type").catch(() => null)) === "password" || (await win.locator(".quick .quick-input").count()) > 0, "no second input box", 5000);
    await win.waitForTimeout(300);
    await win.locator(".quick .quick-input").fill("test-secret-value-9913");
    await win.keyboard.press("Enter");
    const secretsFile = path.join(userData, "secrets.json");
    await page.waitFor(() => fs.existsSync(secretsFile), "the token was not stored", 10000);
    const stored = fs.readFileSync(secretsFile, "utf8");
    assert.ok(/timekeeper/.test(stored), `secret key is not namespaced by plugin: ${stored}`);
    assert.ok(!stored.includes("test-secret-value-9913") && !stored.includes("test-client-id"), "the token is stored in plain text");
    console.log("Set Hub access token stored the token encrypted under the plugin's own key");

    // 5. The session link, on the board card chip and in the chat's Details pane.
    await page.tab("Control Center").first().click();
    await page.board().locator(".chip, .session-chip, [class*=chip]", { hasText: "FakeCo" }).first().waitFor({ timeout: 15000 });
    console.log("the session card shows the timekeeper chip with the mapped client");
    await win.locator('.pane[data-view="argusSessions"] .tree-row', { hasText: titles[0] }).first().click();
    await win.locator(".tabs .tab .label", { hasText: titles[0] }).first().waitFor({ timeout: 20000 });
    const chat = win.frameLocator("iframe.frame:not(.hidden)");
    const select = chat.locator(".det select[aria-label=Client]");
    await select.waitFor({ timeout: 30000 });
    const options = await select.locator("option").allTextContents();
    assert.ok(options.some((text) => text.includes("Automatic (FakeCo")), `options: ${options}`);
    assert.ok(options.some((text) => text.includes("No client")));
    await select.selectOption({ label: "No client" });
    await page.waitFor(async () => (await select.inputValue()) === "none", "the Details pane did not take the pick", 10000);
    await chat.locator(".det", { hasText: "Picked by you" }).waitFor({ timeout: 10000 });
    console.log("the chat Details pane shows the Time section; picking 'No client' is remembered");

    const foreign = hub.requests.filter((r) => !/^\/api\//.test(r.url));
    assert.deepEqual(foreign, [], "unexpected requests reached the fake Hub");
    console.log(`plugin timekeeper test done in ${Math.round((Date.now() - started) / 1000)}s (${hub.requests.length} requests, all to the fake Hub)`);
  } finally {
    await hub.close();
  }
});
