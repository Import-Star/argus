// `npm run test:desktop:commands`: runs every command in package.json from the command palette of the real app (on
// throwaway state) and fails when one ends in "not available in Argus Desktop" or "command not found". Commands that
// need the editor or a terminal are PR4's: they must give a clear toast instead (any toast is accepted for them).
// Not part of `npm test`. Run `npm run compile` first.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSandbox, mod, root, shortcut } from "./harness.mjs";

const contributes = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).contributes;
const hiddenInPalette = new Set((contributes.menus?.commandPalette ?? []).filter((item) => item.when === "false").map((item) => item.command));
// Left out because they leave the sandbox: a browser sign-in, an installer, the OS file manager.
const outsideTheSandbox = new Set(["argus.chat.signIn", "argus.chat.installClaude", "argus.plugins.openFolder"]);

const titles = ["Fix the login bug", "Write the release notes"];
const sandbox = createSandbox("commands", { titles, stopLast: true, deadlineMs: Number(process.env.COMMANDS_DEADLINE_MS) || 240000 });

await sandbox.run(async () => {
  const win = await sandbox.launch();
  await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  await win.locator('.pane[data-view="argusSessions"] .tree-row').first().waitFor({ timeout: 30000 });

  const bad = [];
  const seen = [];
  for (const command of contributes.commands) {
    if (hiddenInPalette.has(command.command) || outsideTheSandbox.has(command.command)) {
      continue;
    }
    await shortcut(sandbox.app, "P", [mod, "Shift"]);
    const input = win.locator(".quick .quick-input");
    await input.waitFor({ timeout: 5000 });
    await input.fill(command.title);
    const item = win.locator(".quick .quick-item", { hasText: command.title }).first();
    await item.waitFor({ timeout: 5000 });
    await item.click();
    // Give the command time to finish, show a pop-up or ask something.
    await win.waitForTimeout(700);
    const toasts = await win.locator(".toast .message").allTextContents();
    const asked = await win.locator(".quick").count();
    seen.push(`${command.command}: ${toasts.length ? `toast "${toasts.join(" | ").slice(0, 80)}"` : asked ? "asked something" : "ok"}`);
    for (const text of toasts) {
      if (/not available in Argus Desktop|command '.*' not found/i.test(text)) {
        bad.push(`${command.command}: ${text}`);
      }
    }
    // Clear what it left on screen.
    for (let i = 0; i < 4 && (await win.locator(".quick").count()); i++) {
      await win.keyboard.press("Escape");
      await win.waitForTimeout(100);
    }
    while (await win.locator(".toast .dismiss").count()) {
      await win.locator(".toast .dismiss").first().click();
    }
  }
  console.log(seen.join("\n"));
  assert.deepEqual(bad, [], `commands that fail in Argus Desktop:\n${bad.join("\n")}`);
  console.log(`${seen.length} commands ran from the palette without a "not available" or "not found" error`);
});
