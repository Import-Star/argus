// `npm run test:desktop:terminal`: the terminal panel in the real app on throwaway state. Ctrl+` opens the panel with a
// shell, a command's output is read from the page, the extension is told what happens (the event probe logs it), a
// second terminal and the list, the + and kill buttons, Ctrl+` hiding and showing the panel, Ctrl+P from inside a
// terminal, a terminal the extension creates (New Terminal from the palette runs in the extension host) showing in the
// panel, dragging the panel taller, maximise, a failed process keeping its entry, closing killing the shell and what it
// started, quitting killing them too, and the panel's open state and height coming back after a restart. Every terminal runs under the sandbox's temp HOME and only runs `echo`, `exit`
// and a `node` that waits. Not part of `npm test` (needs the Electron binary, node-pty's prebuilt binary and a
// display). Run `npm run compile` first.
import assert from "node:assert/strict";
import { createSandbox, mod, shortcut, windowLog } from "./harness.mjs";

const started = Date.now();
const sandbox = createSandbox("terminal", { deadlineMs: Number(process.env.TERMINAL_DEADLINE_MS) || 120000 });
sandbox.expectDaemon = false;
sandbox.env.ARGUS_DESKTOP_EVENT_PROBE = "1";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await sandbox.run(async ({ userData }) => {
  const win = await sandbox.launch();
  await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
  const log = () => windowLog(userData);
  const probe = () => log().split(/\r?\n/).filter((line) => line.includes("probe: "));
  const waitFor = async (check, message, timeout = 15000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await check()) {
        return;
      }
      await win.waitForTimeout(100);
    }
    assert.fail(message);
  };
  const probeHas = (text) => waitFor(() => probe().some((line) => line.includes(text)), `the extension was never told "${text}"; probe log:\n${probe().join("\n")}`);
  const screen = () => win.locator(".terminal-pane:not(.hidden) .xterm-rows").innerText();
  // The screen without line breaks and spaces: a long prompt wraps what is typed after it onto the next row.
  const unwrapped = async () => (await screen()).replace(/\s+/g, "");
  // Wait for the prompt, not just the banner: PowerShell prints its banner well before it reads input, and on a busy
  // machine keys typed in between can be lost.
  const prompt = process.platform === "win32" ? /PS\S*>$/ : /\S/;
  const promptShown = (message) => waitFor(async () => prompt.test(await unwrapped()), message, 45000);
  const tabs = () => win.locator(".terminal-tab");
  const panel = win.locator("[data-terminal-panel]");
  const panelOpen = () => panel.isVisible().catch(() => false);
  const kill = () => win.locator("[data-terminal-action=kill]").click();
  const pids = () => [...log().matchAll(/terminal (terminal-\d+): started .*? \(pid (\d+)\)/g)].map((match) => ({ id: match[1], pid: Number(match[2]) }));
  const runPalette = async (title) => {
    await shortcut(sandbox.app, "P", [mod, "Shift"]);
    const input = win.locator(".quick .quick-input");
    await input.waitFor({ timeout: 5000 });
    await input.fill(title);
    const item = win.locator(".quick .quick-item", { hasText: title }).first();
    await item.waitFor({ timeout: 5000 });
    await item.click();
  };
  // The terminal is drawn a moment before it gets the keyboard; keys pressed in between go to whatever had it.
  const terminalFocused = () => win.evaluate(() => Boolean(document.activeElement?.closest(".terminal-pane:not(.hidden)")));
  const typeLine = async (text) => {
    await waitFor(terminalFocused, "the terminal never got the keyboard");
    await win.keyboard.type(text);
    await win.keyboard.press("Enter");
  };

  // 1. Ctrl+` opens the panel and starts a terminal (none is open yet): the shell's output, and the extension told.
  assert.equal(await panelOpen(), false, "the panel starts hidden");
  assert.equal(await win.locator(".tabs .tab", { hasText: "Terminal" }).count(), 0, "a terminal is not an editor tab");
  await shortcut(sandbox.app, "`", ["Control"]);
  await panel.waitFor({ state: "visible", timeout: 20000 });
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
  await probeHas("probe: terminal open Terminal");
  await probeHas("probe: terminal active Terminal");
  await promptShown("the shell never showed a prompt");
  await typeLine("echo argus-marker-4242");
  // The typed line and the command's output: two occurrences once it has run.
  await waitFor(async () => ((await unwrapped()).match(/argus-marker-4242/g) ?? []).length >= 2, `no echo output; screen:\n${await screen()}`, 30000);
  await probeHas("probe: terminal state Terminal interacted=true");
  const first = pids()[0];
  assert.ok(first && alive(first.pid), "the shell process is running");
  assert.equal(await tabs().count(), 1);
  assert.equal(await win.locator(".tabs .tab", { hasText: "Terminal" }).count(), 0, "the terminal is in the panel, not the tab strip");
  console.log(`Ctrl+\` opened the panel, started a terminal, ran echo and showed its output (shell pid ${first.pid}); the extension saw open, active and the first keystroke`);

  // 1b. Ctrl+` hides the panel (from inside the terminal too) and shows it again with the same shell; the status bar
  // button does the same; Ctrl+P inside a terminal opens Go to File instead of readline's previous command.
  await shortcut(sandbox.app, "`", ["Control"]);
  await panel.waitFor({ state: "hidden", timeout: 5000 });
  await shortcut(sandbox.app, "`", ["Control"]);
  await panel.waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await tabs().count(), 1, "showing the panel again must not start another shell");
  await win.locator("[data-status=terminal]").click();
  await panel.waitFor({ state: "hidden", timeout: 5000 });
  await win.locator("[data-status=terminal]").click();
  await panel.waitFor({ state: "visible", timeout: 5000 });
  await waitFor(async () => (await screen()).includes("argus-marker-4242"), "the shell's screen was lost when the panel was hidden");
  await win.locator(".terminal-pane:not(.hidden) .xterm-helper-textarea").focus();
  await shortcut(sandbox.app, "P", [mod]);
  await win.locator(".quick .quick-input").waitFor({ timeout: 5000 });
  await win.keyboard.press("Escape");
  await win.locator(".quick").waitFor({ state: "detached", timeout: 5000 });
  console.log("Ctrl+` and the status bar button hid and showed the panel without losing the shell; Ctrl+P in a terminal opened Go to File");

  // 1c. A second terminal from the + button: the list has two, the new one is in front, the first keeps its output.
  await win.locator("[data-terminal-action=new]").click();
  await waitFor(async () => (await tabs().count()) === 2, "the + button did not add a terminal");
  await promptShown("the second shell never showed a prompt");
  assert.ok(!(await screen()).includes("argus-marker-4242"), "the new terminal shows the first one's screen");
  await tabs().first().click();
  await waitFor(async () => (await screen()).includes("argus-marker-4242"), "switching back to the first terminal lost its screen");
  console.log("the + button added a second terminal; the list switches between them");

  // 1d. Maximise fills the editor's space, restoring brings it back; dragging the sash makes the panel taller.
  const heightOf = async () => (await panel.boundingBox()).height;
  const before = await heightOf();
  const sash = win.locator(".terminal-sash");
  const box = await sash.boundingBox();
  await win.mouse.move(box.x + 100, box.y + 3);
  await win.mouse.down();
  await win.mouse.move(box.x + 100, box.y - 97, { steps: 5 });
  await win.mouse.up();
  await waitFor(async () => (await heightOf()) > before + 80, `dragging the sash did not make the panel taller (was ${before}, now ${await heightOf()})`);
  const dragged = Math.round(await heightOf());
  await win.locator("[data-terminal-action=maximize]").click();
  await waitFor(async () => (await heightOf()) > dragged + 100 && !(await win.locator(".workspace > .content").isVisible()), "maximise did not fill the editor's space");
  await win.locator("[data-terminal-action=maximize]").click();
  await waitFor(async () => Math.abs((await heightOf()) - dragged) < 3 && (await win.locator(".workspace > .content").isVisible()), "restoring did not bring back the dragged height");
  console.log(`dragging the sash grew the panel from ${Math.round(before)} to ${dragged}px; maximise and restore work`);
  // Remove the second terminal again: the rest of the test expects one.
  await tabs().nth(1).click();
  await kill();
  await waitFor(async () => (await tabs().count()) === 1, "kill did not remove the second terminal");
  await waitFor(async () => (await screen()).includes("argus-marker-4242"), "the first terminal did not come back to the front");

  // 2. A node that waits: closing the tab kills the shell and the node under it.
  await typeLine(`node -e "console.log('CHILDPID'+process.pid);setInterval(()=>{},1000)"`);
  let childPid;
  await waitFor(async () => {
    childPid = Number(/CHILDPID(\d+)/.exec(await screen())?.[1]);
    return Boolean(childPid);
  }, `the node child never printed its pid; screen:\n${await screen()}`);
  assert.ok(alive(childPid) && alive(first.pid));
  await kill();
  await tabs().first().waitFor({ state: "detached", timeout: 10000 });
  await panel.waitFor({ state: "hidden", timeout: 5000 });
  await probeHas("probe: terminal close Terminal exit={\"reason\":3}");
  await waitFor(() => !alive(first.pid) && !alive(childPid), `the process tree survived closing the tab (shell ${alive(first.pid)}, child ${alive(childPid)})`, 10000);
  console.log("killing the terminal closed the empty panel and ended the shell and the node it started; onDidCloseTerminal came with exitStatus.reason User");

  // 3. A terminal the extension creates (the palette's New Terminal runs createTerminal().show() in the extension host)
  // appears in the panel and opens it. A failed process keeps its entry (so its output can be read); a clean exit closes it.
  await runPalette("New Terminal");
  await panel.waitFor({ state: "visible", timeout: 20000 });
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
  await promptShown("the second shell never showed a prompt");
  await typeLine("exit 3");
  await waitFor(async () => (await screen()).includes("Process exited with code 3"), `no exit notice; screen:\n${await screen()}`);
  assert.equal(await tabs().count(), 1, "the failed terminal keeps its entry");
  await probeHas("probe: terminal close Terminal exit={\"code\":3,\"reason\":2}");
  await kill();
  await tabs().first().waitFor({ state: "detached", timeout: 5000 });
  await runPalette("New Terminal");
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
  await promptShown("the third shell never showed a prompt");
  await typeLine("exit 0");
  await tabs().first().waitFor({ state: "detached", timeout: 10000 });
  await probeHas("probe: terminal close Terminal exit={\"code\":0,\"reason\":2}");
  console.log("exit 3 kept the tab with a notice and closing it removed it; exit 0 closed the tab by itself");

  // 4. Ctrl+W in a terminal goes to the shell (it deletes a word), not to the editor tab strip.
  await runPalette("New Terminal");
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
  await promptShown("the fourth shell never showed a prompt");
  await shortcut(sandbox.app, "W", [mod]);
  await win.waitForTimeout(500);
  assert.equal(await tabs().count(), 1, "Ctrl+W closed a terminal");
  assert.ok(await panelOpen(), "Ctrl+W closed the panel");
  const savedHeight = Math.round((await panel.boundingBox()).height);

  // 5. Quitting the app kills a terminal's whole tree.
  await typeLine(`node -e "console.log('QUITPID'+process.pid);setInterval(()=>{},1000)"`);
  let quitPid;
  await waitFor(async () => {
    quitPid = Number(/QUITPID(\d+)/.exec(await screen())?.[1]);
    return Boolean(quitPid);
  }, "the second node child never printed its pid");
  const shellPid = pids().at(-1).pid;
  await sandbox.app.close();
  await waitFor(() => !alive(shellPid) && !alive(quitPid), `quitting left processes running (shell ${alive(shellPid)}, child ${alive(quitPid)})`, 10000);
  console.log("quitting the app killed the terminal's shell and the node under it");

  // 6. The panel's open state and height come back after a restart (the shells do not: there is an empty panel).
  sandbox.app = undefined;
  const again = await sandbox.launch();
  await again.locator("[data-terminal-panel]").waitFor({ state: "visible", timeout: 15000 });
  assert.equal(await again.locator(".terminal-tab").count(), 0, "a shell came back after the restart");
  const restored = Math.round((await again.locator("[data-terminal-panel]").boundingBox()).height);
  assert.ok(Math.abs(restored - savedHeight) <= 2, `the panel height was not restored (saved ${savedHeight}, now ${restored})`);
  console.log(`the panel came back open at ${restored}px after a restart`);
  console.log(`terminal test done in ${Math.round((Date.now() - started) / 1000)}s`);
});
