// `npm run test:desktop:terminal`: terminals in the real app on throwaway state. Opens a terminal from the palette,
// types a command and reads its output from the page, checks the events an extension is told (the event probe logs
// them), that a failed process keeps its tab, that closing a tab kills the shell and what it started, and that
// quitting the app kills them too. Every terminal runs under the sandbox's temp HOME and only runs `echo`, `exit`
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
  const tabs = () => win.locator(".tabs .tab").filter({ has: win.locator(".label") });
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
  const typeLine = async (text) => {
    await win.keyboard.type(text);
    await win.keyboard.press("Enter");
  };

  // 1. New Terminal from the palette: a tab, the shell's output, and the extension told.
  await runPalette("New Terminal");
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
  await probeHas("probe: terminal open Terminal");
  await probeHas("probe: terminal active Terminal");
  // Wait for the prompt, not just the banner: PowerShell prints its banner well before it reads input, and on a busy
  // machine keys typed in between can be lost.
  const prompt = process.platform === "win32" ? /PS [^\n]*>\s*$/m : /\S/;
  await waitFor(async () => prompt.test(await screen()), "the shell never showed a prompt", 45000);
  await typeLine("echo argus-marker-4242");
  // The typed line and the command's output: two occurrences once it has run.
  await waitFor(async () => ((await screen()).match(/argus-marker-4242/g) ?? []).length >= 2, `no echo output; screen:\n${await screen()}`, 30000);
  await probeHas("probe: terminal state Terminal interacted=true");
  const first = pids()[0];
  assert.ok(first && alive(first.pid), "the shell process is running");
  console.log(`New Terminal opened a tab, ran echo and showed its output (shell pid ${first.pid}); the extension saw open, active and the first keystroke`);

  // 2. A node that waits: closing the tab kills the shell and the node under it.
  await typeLine(`node -e "console.log('CHILDPID'+process.pid);setInterval(()=>{},1000)"`);
  let childPid;
  await waitFor(async () => {
    childPid = Number(/CHILDPID(\d+)/.exec(await screen())?.[1]);
    return Boolean(childPid);
  }, `the node child never printed its pid; screen:\n${await screen()}`);
  assert.ok(alive(childPid) && alive(first.pid));
  await tabs().filter({ hasText: "Terminal" }).first().locator(".close").click();
  await tabs().filter({ hasText: "Terminal" }).first().waitFor({ state: "detached", timeout: 10000 });
  await probeHas("probe: terminal close Terminal exit={\"reason\":3}");
  await waitFor(() => !alive(first.pid) && !alive(childPid), `the process tree survived closing the tab (shell ${alive(first.pid)}, child ${alive(childPid)})`, 10000);
  console.log("closing the tab ended the shell and the node it started; onDidCloseTerminal came with exitStatus.reason User");

  // 3. A failed process keeps its tab (so its output can be read); a clean exit closes it.
  await runPalette("New Terminal");
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
  await waitFor(async () => (await screen()).trim().length > 0, "the second shell printed nothing");
  await typeLine("exit 3");
  await waitFor(async () => (await screen()).includes("Process exited with code 3"), `no exit notice; screen:\n${await screen()}`);
  assert.equal(await tabs().filter({ hasText: "Terminal" }).count(), 1, "the failed terminal keeps its tab");
  await probeHas("probe: terminal close Terminal exit={\"code\":3,\"reason\":2}");
  await tabs().filter({ hasText: "Terminal" }).first().locator(".close").click();
  await tabs().filter({ hasText: "Terminal" }).first().waitFor({ state: "detached", timeout: 5000 });
  await runPalette("New Terminal");
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
  await waitFor(async () => (await screen()).trim().length > 0, "the third shell printed nothing");
  await typeLine("exit 0");
  await tabs().filter({ hasText: "Terminal" }).first().waitFor({ state: "detached", timeout: 10000 });
  await probeHas("probe: terminal close Terminal exit={\"code\":0,\"reason\":2}");
  console.log("exit 3 kept the tab with a notice and closing it removed it; exit 0 closed the tab by itself");

  // 4. Ctrl+W in a terminal goes to the shell (it deletes a word), not to the tab strip.
  await runPalette("New Terminal");
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
  await waitFor(async () => (await screen()).trim().length > 0, "the fourth shell printed nothing");
  await shortcut(sandbox.app, "W", [mod]);
  await win.waitForTimeout(500);
  assert.equal(await tabs().filter({ hasText: "Terminal" }).count(), 1, "Ctrl+W closed a terminal tab");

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
  console.log(`terminal test done in ${Math.round((Date.now() - started) / 1000)}s`);
});
