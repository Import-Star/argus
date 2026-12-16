// `npm run test:desktop:updater`: the auto-update flow of the real app against a local static server (a generic-provider
// latest.yml and a fake newer installer). Nothing is downloaded from GitHub and nothing is installed: the run is not
// packaged, ARGUS_DESKTOP_UPDATE_URL points at the server and ARGUS_DESKTOP_UPDATE_DRY_INSTALL=1 records the install.
// Windows only for now: other platforms pick a different electron-updater class (AppImage, Squirrel.Mac) that needs
// a real packaged build; the platform-independent logic is covered by test/desktopUpdate.test.ts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { createSandbox } from "./harness.mjs";

if (process.platform !== "win32") {
  console.log(`updater e2e skipped on ${process.platform} (Windows only; see test/desktopUpdate.test.ts for the logic)`);
  process.exit(0);
}

const NEWER = "99.0.0";
const installerName = `Argus-Desktop-Setup-${NEWER}.exe`;
const installer = Buffer.from("MZ fake installer, never run\n".repeat(2000));
const sha512 = createHash("sha512").update(installer).digest("base64");
const latest = [`version: ${NEWER}`, "files:", `  - url: ${installerName}`, `    sha512: ${sha512}`, `    size: ${installer.length}`, `path: ${installerName}`, `sha512: ${sha512}`, `releaseDate: '2026-01-01T00:00:00.000Z'`, ""].join("\n");

const requests = [];
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://x").pathname;
  requests.push(pathname);
  if (pathname === "/latest.yml") {
    res.writeHead(200, { "content-type": "text/yaml" }).end(latest);
  } else if (pathname === `/${installerName}`) {
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": installer.length }).end(installer);
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

const sandbox = createSandbox("updater", { deadlineMs: Number(process.env.SMOKE_DEADLINE_MS) || 100000 });
sandbox.expectDaemon = false;
Object.assign(sandbox.env, { ARGUS_DESKTOP_UPDATE_URL: url, ARGUS_DESKTOP_UPDATE_DRY_INSTALL: "1", ARGUS_DESKTOP_UPDATE_DELAY_MS: "500" });

try {
  await sandbox.run(async () => {
    const win = await sandbox.launch();
    const toast = win.locator(".toast", { hasText: "is ready" });
    await toast.waitFor({ timeout: 60000 }).catch(async (error) => {
      console.error("update state:", JSON.stringify(await sandbox.app.evaluate(() => globalThis.__argusDesktopUpdate?.())), "requests:", requests.join(","), JSON.stringify((await sandbox.app.evaluate(() => globalThis.__argusDesktopUpdate())).log));
      throw error;
    });
    assert.equal((await toast.innerText()).includes(`Argus Desktop ${NEWER} is ready \u2014 Restart to update`), true, await toast.innerText());
    const state = await sandbox.app.evaluate(() => globalThis.__argusDesktopUpdate());
    assert.deepEqual(state.state, { kind: "ready", version: NEWER });
    assert.equal(state.installs, 0);
    assert.ok(requests.includes("/latest.yml") && requests.includes(`/${installerName}`), requests.join(","));
    console.log("update found and downloaded from the local server; toast shown");

    // The tray menu and the Help menu carry the Restart item.
    const labels = await sandbox.app.evaluate(({ Menu }) => {
      const help = Menu.getApplicationMenu().items.find((item) => item.label === "Help");
      return help.submenu.items.map((item) => item.label);
    });
    assert.ok(labels.includes(`Restart to Update (${NEWER})`) && labels.includes("Check for Updates..."), labels.join(" | "));

    await toast.getByRole("button", { name: "Restart to update" }).click();
    // The install first asks the daemon how many chats are open (up to 3 s each try), so allow for a busy machine.
    for (let i = 0; i < 150; i++) {
      if ((await sandbox.app.evaluate(() => globalThis.__argusDesktopUpdate())).installs === 1) break;
      await win.waitForTimeout(100);
    }
    assert.equal((await sandbox.app.evaluate(() => globalThis.__argusDesktopUpdate())).installs, 1, "Restart to update did not install");
    console.log("Restart to update installed (recorded, not run) with no chat busy");
  });
} finally {
  server.close();
}
