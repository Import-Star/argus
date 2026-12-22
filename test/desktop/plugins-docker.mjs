// `npm run test:desktop:plugins`, part 2: the docker-wsl plugin (unchanged, copied into the sandbox). Its tab lists
// containers through `wsl -d Ubuntu docker ...`; Shell opens a terminal tab running `docker exec` in a container.
// Other projects' containers live in the same Docker: this script only ever acts on one throwaway container it
// creates itself (argus-desktop-test-<random>, --rm) and removes it in cleanup. The tab's polling only runs
// `docker ps -a`. Skipped with a message when wsl.exe, the distro, docker or the node:24 / alpine image is missing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSandbox } from "./harness.mjs";
import { installPlugin, missing, pageHelpers } from "./pluginKit.mjs";

const skip = (why) => {
  console.log(`SKIP docker-wsl plugin test: ${why}`);
  process.exit(0);
};
const reason = missing("docker-wsl");
if (reason) skip(reason);
if (process.platform !== "win32") skip("the plugin drives Docker through wsl.exe (Windows only)");
const wsl = (...args) => spawnSync("wsl.exe", ["-d", "Ubuntu", "--", ...args], { encoding: "utf8", timeout: 60000 });
const probe = wsl("docker", "version", "--format", "{{.Server.Version}}");
if (probe.status !== 0) skip(`docker is not reachable in the WSL distro Ubuntu (${(probe.stderr || probe.stdout || "").replace(/\0/g, "").trim().slice(0, 120)})`);
const image = ["node:24", "alpine"].find((name) => wsl("docker", "image", "inspect", name).status === 0);
if (!image) skip("neither node:24 nor alpine is already present, and this test never pulls images");

const started = Date.now();
const name = `argus-desktop-test-${randomBytes(4).toString("hex")}`;
const sandbox = createSandbox("plugin-docker", { deadlineMs: Number(process.env.PLUGIN_DEADLINE_MS) || 150000 });
sandbox.expectDaemon = false;
let created = false;

await sandbox.run(async () => {
  try {
    installPlugin(sandbox, "docker-wsl");
    // --rm: it vanishes when stopped. `sleep` ends it by itself after 3 minutes whatever happens.
    const run = wsl("docker", "run", "-d", "--rm", "--name", name, image, "sleep", "180");
    assert.equal(run.status, 0, `could not start the throwaway container: ${run.stderr}`);
    created = true;

    const win = await sandbox.launch();
    await win.waitForSelector("iframe[data-panel]", { timeout: 30000 });
    const page = pageHelpers(win, sandbox);
    await page.boardTab("Docker");
    const row = page.board().locator(".dk-row", { hasText: name });
    await row.waitFor({ timeout: 30000 });
    console.log("the Docker tab lists the throwaway container");

    await row.locator('button[data-act="terminal"]').first().click();
    await win.locator("[data-terminal-panel] .terminal-tab", { hasText: `docker: ${name}` }).first().waitFor({ timeout: 20000 });
    const screen = () => win.locator(".terminal-pane:not(.hidden) .xterm-rows").innerText();
    await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 20000 });
    await page.waitFor(async () => (await screen()).trim().length > 0, "the container shell printed nothing", 30000);
    await win.keyboard.type("echo argus-$((20+22))");
    await win.keyboard.press("Enter");
    await page.waitFor(async () => (await screen()).includes("argus-42"), `no output from the container shell; screen:\n${await screen()}`, 20000);
    console.log("Shell opened a panel terminal running docker exec in the container and its output shows");

    await win.locator("[data-terminal-action=kill]").first().click();
    await win.locator("[data-terminal-panel] .terminal-tab", { hasText: `docker: ${name}` }).first().waitFor({ state: "detached", timeout: 10000 });
    console.log("killing the terminal ended the shell");
    console.log(`plugin docker-wsl test done in ${Math.round((Date.now() - started) / 1000)}s`);
  } finally {
    // Only the container this run created, by its unique name. (sandbox.run exits the process afterwards.)
    if (created) {
      const gone = wsl("docker", "rm", "-f", name);
      console.log(gone.status === 0 ? `removed ${name}` : `COULD NOT REMOVE ${name}: ${gone.stderr}`);
    }
  }
});
