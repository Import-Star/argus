// `npm run test:desktop:import`: the first-run offer to copy the argus.* settings from VS Code. The VS Code settings
// file is under the throwaway APPDATA / HOME (never the real one). First launch asks and imports; the second does not
// ask again. A third run with a "No thanks" answer is covered by the unit tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox } from "./harness.mjs";

const vscode = ["{", "  // from VS Code", '  "editor.fontSize": 14,', '  "argus.usage.enabled": false,', '  "argus.chat.askForFolder": true,', "}", ""].join("\n");
const sandbox = createSandbox("import", { noSettingsFile: true, vscodeSettings: vscode, deadlineMs: Number(process.env.SMOKE_DEADLINE_MS) || 100000 });
sandbox.expectDaemon = false;

await sandbox.run(async ({ userData }) => {
  const settingsFile = path.join(userData, "settings.json");
  assert.ok(!fs.existsSync(settingsFile));
  let win = await sandbox.launch();
  const toast = win.locator(".toast", { hasText: "Argus setting" });
  await toast.waitFor({ timeout: 30000 });
  assert.ok((await toast.innerText()).includes("2 Argus settings"), await toast.innerText());
  await toast.getByRole("button", { name: "Import" }).click();
  for (let i = 0; i < 50 && !fs.existsSync(settingsFile); i++) await win.waitForTimeout(100);
  const text = fs.readFileSync(settingsFile, "utf8");
  assert.ok(text.includes('"argus.usage.enabled": false') && text.includes('"argus.chat.askForFolder": true'), text);
  assert.ok(!text.includes("editor.fontSize"), "a non-argus setting was imported");
  console.log("first run offered the import and copied the argus.* keys only");
  await win.waitForTimeout(500);
  const answered = JSON.parse(fs.readFileSync(path.join(userData, "globalState.json"), "utf8"))["argus.desktop.settingsImportAnswered"];
  assert.equal(answered, "imported");
  await sandbox.app.close();
  sandbox.app = undefined;

  // The answer is remembered even though settings.json now exists; remove it to prove globalState is what decides.
  fs.rmSync(settingsFile);
  win = await sandbox.launch();
  await win.locator(".tabs .tab", { hasText: "Control Center" }).waitFor({ timeout: 30000 });
  await win.waitForTimeout(2500);
  assert.equal(await win.locator(".toast", { hasText: "Argus setting" }).count(), 0, "asked a second time");
  console.log("the answer is remembered; no second offer");
});
