// `npm run test:desktop:packaged`: starts the UNPACKED build (dist/win-unpacked, dist/mac*/..app, dist/linux-unpacked) on
// throwaway state and checks what only a packaged app can get wrong: it is packaged, hooks, skills and the daemon are
// found unpacked, the chat daemon starts from the unpacked daemon.js on a private socket, a terminal opens (node-pty's
// native module loads from the package), the RunAsNode fuse is on, and everything has stopped afterwards.
// Never installs or registers anything: the harness sets ARGUS_DESKTOP_NO_OS_INTEGRATION=1 and a temp HOME, APPDATA,
// userData and socket. Not part of `npm run test:desktop`. Run `npm run desktop:dist:dir` first.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { configScalar } from "../../desktop/shared/product.ts";
import { createSandbox, mod, root, shortcut, windowLog } from "./harness.mjs";

const productName = configScalar(fs.readFileSync(path.join(root, "desktop", "electron-builder.yml"), "utf8"), "productName");
const executableName = configScalar(fs.readFileSync(path.join(root, "desktop", "electron-builder.yml"), "utf8"), "executableName") ?? "argus-desktop";
const dist = path.join(root, "dist");
const candidates = {
  win32: [path.join(dist, "win-unpacked", `${productName}.exe`)],
  darwin: [path.join(dist, process.arch === "arm64" ? "mac-arm64" : "mac", `${productName}.app`, "Contents", "MacOS", productName)],
  linux: [path.join(dist, "linux-unpacked", executableName)]
}[process.platform] ?? [];
const executable = candidates.find((file) => fs.existsSync(file));
if (!executable) {
  console.error(`No unpacked build found (looked for ${candidates.join(", ")}). Run npm run desktop:dist:dir first.`);
  process.exit(1);
}
const resources = process.platform === "darwin" ? path.resolve(executable, "..", "..", "Resources") : path.join(path.dirname(executable), "resources");

const titles = ["Fix the login bug", "Write the release notes", "Tidy the build scripts"];
const sandbox = createSandbox("packaged", { titles, stopLast: true, deadlineMs: Number(process.env.PACKAGED_DEADLINE_MS) || 120000 });
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
let appPid;
let daemonPid;
process.on("exit", () => {
  // Quitting must leave nothing behind (the daemon is stopped by the harness).
  const left = [appPid, daemonPid].filter((pid) => pid && alive(pid));
  if (left.length) {
    console.error(`still running after the test: ${left.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log("nothing left running (app and daemon stopped)");
  }
});

await sandbox.run(async ({ home, userData, work, env }) => {
  // The build is a one-folder app: the extension is app.asar, the files that must be real files are beside it.
  const unpacked = path.join(resources, "app.asar.unpacked");
  for (const file of [
    ["hooks", "session-tracker.ts"],
    ["skills", "argus-link-prs", "SKILL.md"],
    ["out", "chat", "daemon.js"],
    ["node_modules", "@lydell", `node-pty-${process.platform}-${process.arch}`, "package.json"]
  ]) {
    assert.ok(fs.existsSync(path.join(unpacked, ...file)), `${file.join("/")} is not unpacked`);
  }
  assert.ok(fs.existsSync(path.join(resources, "app.asar")), "no app.asar");
  assert.ok(fs.existsSync(path.join(resources, "THIRD_PARTY_NOTICES.txt")), "no THIRD_PARTY_NOTICES.txt in the install");
  const ptyDir = path.join(unpacked, "node_modules", "@lydell", `node-pty-${process.platform}-${process.arch}`, "prebuilds");
  assert.ok(fs.readdirSync(ptyDir, { recursive: true }).some((name) => String(name).endsWith(".node")), "node-pty has no prebuilt .node file");
  console.log("hooks, skills, daemon.js and node-pty's native files are unpacked; notices are in the install");

  // Fuses: RunAsNode must stay on (the daemon fallback), the app must only load from the asar.
  const fuses = spawnSync(process.execPath, [path.join(path.dirname(createRequire(import.meta.url).resolve("@electron/fuses/package.json")), "dist", "bin.js"), "read", "--app", executable], { encoding: "utf8" });
  assert.match(fuses.stdout, /RunAsNode is Enabled/, `fuses:\n${fuses.stdout}${fuses.stderr}`);
  assert.match(fuses.stdout, /OnlyLoadAppFromAsar is Enabled/, `fuses:\n${fuses.stdout}`);
  console.log("fuses: RunAsNode and OnlyLoadAppFromAsar are on");

  const win = await sandbox.launch(["--folder", work], { packaged: executable });
  appPid = sandbox.app.process().pid;
  const info = await sandbox.app.evaluate(({ app }) => ({ packaged: app.isPackaged, appPath: app.getAppPath(), name: app.getName(), userData: app.getPath("userData"), resources: process.resourcesPath }));
  assert.equal(info.packaged, true, "app.isPackaged is false: that is not the unpacked build");
  assert.ok(info.appPath.endsWith("app.asar"), info.appPath);
  assert.equal(info.name, productName);
  assert.equal(path.resolve(info.userData), path.resolve(sandbox.userData), "the app did not use the temp userData folder");
  assert.equal(fs.realpathSync.native(info.resources), fs.realpathSync.native(resources));
  console.log(`started ${path.basename(executable)}: packaged, ${info.appPath}`);

  // OS integration is off: nothing registered the argus:// scheme for this run (the flag is in the harness env).
  assert.equal(env.ARGUS_DESKTOP_NO_OS_INTEGRATION, "1");

  // 1. The board renders the fixture sessions.
  const board = () => win.frameLocator("iframe[data-panel]").first();
  await win.waitForSelector("iframe[data-panel]", { timeout: 40000 });
  for (const title of titles) {
    await board().getByText(title).first().waitFor({ timeout: 30000 });
  }
  console.log("board shows the fixture sessions");

  // The Help menu has About and the licences.
  const menu = await sandbox.app.evaluate(({ Menu }) => {
    const out = [];
    const walk = (items) => items.forEach((item) => { out.push(item.label); if (item.submenu) walk(item.submenu.items); });
    walk(Menu.getApplicationMenu()?.items ?? []);
    return out;
  });
  assert.ok(menu.includes("Third-Party Licences"), `menu: ${menu.join(" | ")}`);
  assert.ok(menu.some((label) => label.startsWith("About ")), `menu: ${menu.join(" | ")}`);

  // 2. A chat tab opens and its daemon starts from the unpacked daemon.js, on the private socket.
  await sandbox.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  const attention = win.locator('.statusbar .status-item.clickable:has-text("need you")');
  await attention.waitFor({ timeout: 30000 });
  await attention.click();
  const row = win.locator(".quick .quick-item", { hasText: titles[2] });
  await row.waitFor({ timeout: 10000 });
  await row.click();
  await win.locator(".tabs .tab .label", { hasText: titles[2] }).first().waitFor({ timeout: 20000 });
  await win.frameLocator("iframe.frame:not(.hidden)").locator("textarea, [contenteditable='true']").first().waitFor({ timeout: 30000 });
  console.log("chat tab renders its composer");

  const infoFile = path.join(home, ".claude", "argus", "chat-daemon.json");
  for (let i = 0; i < 100 && !fs.existsSync(infoFile); i++) await new Promise((resolve) => setTimeout(resolve, 200));
  const daemon = JSON.parse(fs.readFileSync(infoFile, "utf8"));
  daemonPid = daemon.pid;
  assert.ok(daemonPid && alive(daemonPid), "the chat daemon is not running");
  const sha = createHash("sha256").update(fs.readFileSync(path.join(unpacked, "out", "chat", "daemon.js"))).digest("hex").slice(0, 16);
  const copy = path.join(home, ".claude", "argus", "daemon", `${sha}.js`);
  assert.ok(fs.existsSync(copy), `the daemon did not start from the build's daemon.js (expected ${copy}; found ${fs.existsSync(path.dirname(copy)) ? fs.readdirSync(path.dirname(copy)).join(", ") : "no daemon folder"})`);
  await new Promise((resolve, reject) => {
    const socket = net.connect(env.ARGUS_CHAT_SOCKET);
    const timer = setTimeout(() => reject(new Error(`nothing listens on ${env.ARGUS_CHAT_SOCKET}`)), 5000);
    socket.on("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    });
    socket.on("error", reject);
  });
  console.log(`chat daemon pid ${daemonPid} runs ${path.basename(copy)} and listens on the private socket`);

  // The host marker other Argus hosts see points at the installed extension.
  const markers = fs.readdirSync(path.join(home, ".claude", "argus", "hosts")).map((file) => JSON.parse(fs.readFileSync(path.join(home, ".claude", "argus", "hosts", file), "utf8")));
  assert.ok(markers.some((marker) => String(marker.installPath).endsWith("app.asar")), `host markers: ${JSON.stringify(markers)}`);
  console.log("host marker points at app.asar");

  // 3. A terminal opens: node-pty loads from the package and the shell answers.
  await shortcut(sandbox.app, "P", [mod, "Shift"]);
  const input = win.locator(".quick .quick-input");
  await input.waitFor({ timeout: 5000 });
  await input.fill("New Terminal");
  await win.locator(".quick .quick-item", { hasText: "New Terminal" }).first().click();
  await win.locator(".terminal-pane:not(.hidden) .xterm").waitFor({ timeout: 30000 });
  const screen = () => win.locator(".terminal-pane:not(.hidden) .xterm-rows").innerText();
  // Without line breaks and spaces: a long prompt wraps what is typed after it onto the next row.
  const unwrapped = async () => (await screen()).replace(/\s+/g, "");
  // The prompt, not just PowerShell's banner: keys typed before it reads input can be lost.
  const prompt = process.platform === "win32" ? /PS\S*>$/ : /\S/;
  const end = Date.now() + 45000;
  while (Date.now() < end && !prompt.test(await unwrapped())) await win.waitForTimeout(200);
  await win.keyboard.type("echo packaged-marker-77");
  await win.keyboard.press("Enter");
  const until = Date.now() + 15000;
  while (Date.now() < until && ((await unwrapped()).match(/packaged-marker-77/g) ?? []).length < 2) await win.waitForTimeout(200);
  assert.ok(((await unwrapped()).match(/packaged-marker-77/g) ?? []).length >= 2, `no echo output; screen:\n${await screen()}`);
  console.log("terminal opened and ran echo (node-pty works from the package)");

  assert.ok(!windowLog(userData).includes("Argus Desktop failed"), "the window log reports a failure");
});
