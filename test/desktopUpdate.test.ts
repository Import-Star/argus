import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { UpdateController } from "../desktop/main/update/controller.ts";
import type { UpdateDeps, UpdaterLike, UpdateState } from "../desktop/main/update/controller.ts";
import { daemonRunsFromApp, queryDaemonStatus } from "../desktop/main/update/daemonStatus.ts";
import { askText, canSelfUpdate, dryInstall, feedOverride, installPlan, isDeveloperIdSigned, isNewerVersion, releasePageUrl, updatesAllowed } from "../desktop/main/update/policy.ts";
import type { DaemonStatus } from "../desktop/main/update/policy.ts";
import { DAEMON_PROTOCOL, encodeFrame, frameReader } from "../src/chat/daemonProtocol.ts";

describe("update policy", () => {
  it("compares versions with semver rules", () => {
    assert.equal(isNewerVersion("0.10.0", "0.9.9"), true);
    assert.equal(isNewerVersion("1.0.0", "1.0.0"), false);
    assert.equal(isNewerVersion("1.0.0-beta.1", "1.0.0"), false);
    assert.equal(isNewerVersion("1.0.0", "1.0.0-beta.1"), true);
    assert.equal(isNewerVersion("garbage", "1.0.0"), false);
    assert.equal(isNewerVersion(undefined, "1.0.0"), false);
  });

  it("updates only in an installed app, unless NO_OS_INTEGRATION or a test feed says otherwise", () => {
    assert.equal(updatesAllowed(true, {}), true);
    assert.equal(updatesAllowed(false, {}), false);
    assert.equal(updatesAllowed(true, { ARGUS_DESKTOP_NO_OS_INTEGRATION: "1" }), false);
    assert.equal(updatesAllowed(false, { ARGUS_DESKTOP_UPDATE_URL: "http://127.0.0.1:1/" }), true);
  });

  it("honours the test feed and dry install only when not packaged", () => {
    const env = { ARGUS_DESKTOP_UPDATE_URL: "http://127.0.0.1:1/", ARGUS_DESKTOP_UPDATE_DRY_INSTALL: "1" };
    assert.equal(feedOverride(false, env), "http://127.0.0.1:1/");
    assert.equal(feedOverride(true, env), undefined);
    assert.equal(dryInstall(false, env), true);
    assert.equal(dryInstall(true, env), false);
    // A packaged app with the feed variable and no NO_OS_INTEGRATION still uses only its GitHub feed.
    assert.equal(updatesAllowed(true, env), true);
  });

  it("falls back to the release page for an unsigned Mac build", () => {
    assert.equal(canSelfUpdate("darwin", false), false);
    assert.equal(canSelfUpdate("darwin", true), true);
    assert.equal(canSelfUpdate("win32", false), true);
    assert.equal(canSelfUpdate("linux", false), true);
    assert.equal(releasePageUrl("1.2.3"), "https://github.com/Import-Star/argus/releases/tag/v1.2.3");
  });

  it("reads codesign output", () => {
    assert.equal(isDeveloperIdSigned("Identifier=x\nAuthority=Developer ID Application: Import Star (ABC123)\nAuthority=Apple Root CA\n"), true);
    assert.equal(isDeveloperIdSigned("Identifier=x\nSignature=adhoc\n"), false);
    assert.equal(isDeveloperIdSigned("code object is not signed at all"), false);
  });

  it("decides whether to ask before installing", () => {
    assert.deepEqual(installPlan({ running: false }), { kind: "install" });
    assert.deepEqual(installPlan({ running: true, busy: [], onApp: false }), { kind: "install" });
    assert.deepEqual(installPlan({ running: true, busy: [], onApp: true, open: 2 }), { kind: "ask", reason: "daemon", busy: [], warnDaemon: true });
    assert.deepEqual(installPlan({ running: true, busy: [], onApp: true }), { kind: "ask", reason: "daemon", busy: [], warnDaemon: true });
    assert.deepEqual(installPlan({ running: true, busy: [], onApp: true, open: 0 }), { kind: "install" });
    assert.deepEqual(installPlan({ running: true, busy: ["a", "b"], onApp: false }), { kind: "ask", reason: "busy", busy: ["a", "b"], warnDaemon: false });
    assert.deepEqual(installPlan({ running: true, busy: undefined, onApp: true }), { kind: "ask", reason: "unknown", busy: [], warnDaemon: true });
    const text = askText({ kind: "ask", reason: "busy", busy: ["a"], warnDaemon: true });
    assert.match(text.message, /A chat is still working/);
    assert.match(text.detail, /background process is running from this app/);
  });
});

describe("daemon status", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "argus-status-"));
  let counter = 0;
  let socketPath = "";
  const nextSocket = () => (socketPath = process.platform === "win32" ? String.raw`\\.\pipe\argus-status-${process.pid}-${Date.now()}-${++counter}` : path.join(home, `s${counter}.sock`));
  nextSocket();

  // A fake daemon: hello then busy, answering busy with `busy` or "Unknown op busy" like an older daemon.
  function fakeDaemon(busy: string[] | "old"): Promise<net.Server> {
    nextSocket();
    return new Promise((resolve) => {
      const server = net.createServer((socket) => {
        const read = frameReader((raw) => {
          const frame = raw as { id: number; op: string; token?: string; protocol?: number };
          if (frame.op === "hello") {
            assert.equal(frame.token, "tok");
            assert.equal(frame.protocol, DAEMON_PROTOCOL);
            socket.write(encodeFrame({ id: frame.id, ok: true, result: { protocol: DAEMON_PROTOCOL, build: "x", builtAt: 1, sessions: busy === "old" ? [] : ["s1"] } }));
          } else if (frame.op === "busy" && busy !== "old") {
            socket.write(encodeFrame({ id: frame.id, ok: true, result: busy }));
          } else {
            socket.write(encodeFrame({ id: frame.id, ok: false, error: `Unknown op ${frame.op}` }));
          }
        });
        socket.on("data", read);
        socket.on("error", () => {});
      });
      server.listen(socketPath, () => resolve(server));
    });
  }

  async function status(info: object | undefined): Promise<DaemonStatus> {
    const saved = { socket: process.env.ARGUS_CHAT_SOCKET, home: process.env.HOME, profile: process.env.USERPROFILE };
    process.env.ARGUS_CHAT_SOCKET = socketPath;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    const infoFile = path.join(os.homedir(), ".claude", "argus", "chat-daemon.json");
    fs.rmSync(infoFile, { force: true });
    if (info) {
      fs.mkdirSync(path.dirname(infoFile), { recursive: true });
      fs.writeFileSync(infoFile, JSON.stringify(info));
    }
    try {
      return await queryDaemonStatus(2000);
    } finally {
      for (const [key, value] of [["ARGUS_CHAT_SOCKET", saved.socket], ["HOME", saved.home], ["USERPROFILE", saved.profile]] as const) {
        value === undefined ? delete process.env[key] : (process.env[key] = value);
      }
    }
  }

  it("reports no daemon without an info file or a listener", async () => {
    assert.deepEqual(await status(undefined), { running: false });
    assert.deepEqual(await status({ token: "tok" }), { running: false });
  });

  it("lists the busy chats of a daemon that knows the request", async () => {
    const server = await fakeDaemon(["s1"]);
    try {
      assert.deepEqual(await status({ token: "tok", electron: true, executable: process.execPath }), { running: true, busy: ["s1"], onApp: true, open: 1 });
      assert.deepEqual(await status({ token: "tok", electron: true, executable: "elsewhere/Code.exe" }), { running: true, busy: ["s1"], onApp: false, open: 1 });
      assert.deepEqual(await status({ token: "tok" }), { running: true, busy: ["s1"], onApp: false, open: 1 });
    } finally {
      server.close();
    }
  });

  it("can't tell with an older daemon", async () => {
    const server = await fakeDaemon("old");
    try {
      assert.deepEqual(await status({ token: "tok" }), { running: true, busy: undefined, onApp: false });
    } finally {
      server.close();
    }
  });
});

class FakeUpdater implements UpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  checks = 0;
  onCheck: (() => void) | undefined;
  installed = 0;
  private listeners = new Map<string, (arg: never) => void>();
  on(event: string, listener: (arg: never) => void): this {
    this.listeners.set(event, listener);
    return this;
  }
  emit(event: string, arg?: unknown): void {
    this.listeners.get(event)?.(arg as never);
  }
  async checkForUpdates(): Promise<void> {
    this.checks++;
    this.onCheck?.();
  }
  quitAndInstall(): void {
    this.installed++;
  }
}

interface Harness {
  controller: UpdateController;
  updater: FakeUpdater;
  toasts: Array<{ message: string; buttons: string[] }>;
  asked: Array<{ message: string; buttons: string[] }>;
  opened: string[];
  states: UpdateState[];
  status: { value: DaemonStatus };
  answers: { toast: number | undefined; ask: number | undefined };
  auto: { value: boolean };
}

function harness(options: { prepareQuit?: () => Promise<boolean>; installFailed?: (message: string) => void; product?: string; platform?: string; signed?: boolean; status?: DaemonStatus } = {}): Harness {
  const updater = new FakeUpdater();
  const h: Harness = { updater, toasts: [], asked: [], opened: [], states: [], status: { value: options.status ?? { running: false } }, answers: { toast: undefined, ask: undefined }, auto: { value: true }, controller: undefined as never };
  const deps: UpdateDeps = {
    updater,
    currentVersion: "1.0.0",
    productName: options.product,
    platform: options.platform ?? "win32",
    autoEnabled: () => h.auto.value,
    prepareQuit: options.prepareQuit,
    installFailed: options.installFailed,
    isSigned: async () => options.signed ?? false,
    daemonStatus: async () => h.status.value,
    initialDelayMs: 3_600_000,
    intervalMs: 3_600_000,
    idlePollMs: 5,
    ui: {
      toast: async (message, buttons) => {
        h.toasts.push({ message, buttons: buttons.map((button) => button.title) });
        return h.answers.toast;
      },
      ask: async (message, _detail, buttons) => {
        h.asked.push({ message, buttons });
        return h.answers.ask;
      },
      openExternal: (url) => void h.opened.push(url),
      stateChanged: (state) => void h.states.push(state),
      log: () => {}
    }
  };
  h.controller = new UpdateController(deps);
  return h;
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

describe("the daemon runs from this app", () => {
  it("only when the daemon's own executable is this app's binary", () => {
    assert.equal(daemonRunsFromApp({ electron: true, executable: process.execPath }, process.execPath), true);
    // VS Code's Electron also sets electron: true.
    assert.equal(daemonRunsFromApp({ electron: true, executable: path.join(os.tmpdir(), "Code.exe") }, process.execPath), false);
    assert.equal(daemonRunsFromApp({ electron: true }, process.execPath), false);
    assert.equal(daemonRunsFromApp({ executable: process.execPath }, process.execPath), false);
  });
});

describe("update controller", () => {
  it("a failed download is an error, and the next check starts again", async () => {
    const h = harness();
    await h.controller.start();
    await h.controller.check(false);
    h.updater.emit("update-available", { version: "1.1.0" });
    assert.equal(h.controller.state.kind, "downloading");
    h.updater.emit("error", new Error("net::ERR_CONTENT_LENGTH_MISMATCH"));
    assert.equal(h.controller.state.kind, "error");
    await h.controller.check(true);
    assert.equal(h.updater.checks, 2);
    h.controller.stop();
  });

  it("an unsigned Mac is told about a version once, however many checks find it", async () => {
    const h = harness({ platform: "darwin", signed: false });
    await h.controller.start();
    for (let i = 0; i < 3; i++) {
      await h.controller.check(false);
      h.updater.emit("update-available", { version: "1.1.0" });
      await tick();
    }
    assert.equal(h.toasts.length, 1);
    assert.equal(h.controller.state.kind, "manual");
    h.updater.emit("update-available", { version: "1.2.0" });
    await tick();
    assert.equal(h.toasts.length, 2);
    h.controller.stop();
  });

  it("a failed background check keeps the version an unsigned Mac already found", async () => {
    const h = harness({ platform: "darwin", signed: false });
    await h.controller.start();
    h.updater.onCheck = () => h.updater.emit("update-available", { version: "1.1.0" });
    await h.controller.check(false);
    assert.equal(h.controller.state.kind, "manual");
    h.updater.onCheck = () => {
      throw new Error("net::ERR_INTERNET_DISCONNECTED");
    };
    await h.controller.check(false);
    assert.deepEqual(h.controller.state, { kind: "manual", version: "1.1.0", url: "https://github.com/Import-Star/argus/releases/tag/v1.1.0" });
    h.controller.stop();
  });

  it("a manual check on an unsigned Mac does not also toast", async () => {
    const h = harness({ platform: "darwin", signed: false });
    await h.controller.start();
    h.updater.onCheck = () => h.updater.emit("update-available", { version: "1.1.0" });
    const state = await h.controller.check(true);
    await tick();
    assert.equal(state.kind, "manual");
    assert.equal(h.toasts.length, 0);
    h.controller.stop();
  });

  it("asks before installing when the daemon runs on the app and no chat is busy", async () => {
    const h = harness({ status: { running: true, busy: [], onApp: true, open: 1 } });
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    await h.controller.restart();
    assert.equal(h.asked.length, 1);
    assert.equal(h.updater.installed, 0);
    h.controller.stop();
  });

  it("names the product from the deps in its messages", async () => {
    const h = harness({ product: "Argus Studio" });
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    await tick();
    assert.match(h.toasts[0].message, /^Argus Studio 1.1.0 is ready/);
    h.controller.stop();
  });

  it("downloads in the background and offers Restart to update", async () => {
    const h = harness();
    await h.controller.start();
    assert.equal(h.updater.autoDownload, true);
    assert.equal(h.updater.autoInstallOnAppQuit, false);
    await h.controller.check(false);
    assert.equal(h.updater.checks, 1);
    h.updater.emit("update-available", { version: "1.1.0" });
    assert.deepEqual(h.controller.state, { kind: "downloading", version: "1.1.0" });
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    await tick();
    assert.deepEqual(h.controller.state, { kind: "ready", version: "1.1.0" });
    assert.equal(h.toasts[0].message, "Argus Desktop 1.1.0 is ready \u2014 Restart to update");
    assert.deepEqual(h.toasts[0].buttons, ["Restart to update", "Later"]);
    h.controller.stop();
  });

  it("ignores an update that is not newer", async () => {
    const h = harness();
    await h.controller.start();
    h.updater.emit("update-available", { version: "1.0.0" });
    assert.equal(h.controller.state.kind, "idle");
    h.controller.stop();
  });

  it("does not check in the background when the setting is off, but does when asked", async () => {
    const h = harness();
    await h.controller.start();
    h.auto.value = false;
    await h.controller.check(false);
    assert.equal(h.updater.checks, 0);
    await h.controller.check(true);
    assert.equal(h.updater.checks, 1);
    h.controller.stop();
  });

  it("restarts at once when no chat is busy", async () => {
    const h = harness({ status: { running: true, busy: [], onApp: false } });
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    await h.controller.restart();
    assert.equal(h.updater.installed, 1);
    assert.equal(h.asked.length, 0);
    h.controller.stop();
  });

  it("asks when chats are busy, and Install now installs", async () => {
    const h = harness({ status: { running: true, busy: ["a"], onApp: false } });
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    h.answers.ask = 1;
    await h.controller.restart();
    assert.deepEqual(h.asked[0].buttons, ["Install when chats are idle", "Install now", "Cancel"]);
    assert.equal(h.updater.installed, 1);
    h.controller.stop();
  });

  it("Cancel installs nothing", async () => {
    const h = harness({ status: { running: true, busy: ["a"], onApp: false } });
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    h.answers.ask = 2;
    await h.controller.restart();
    await tick();
    assert.equal(h.updater.installed, 0);
    h.controller.stop();
  });

  it("waits until the chats are idle, then installs", async () => {
    const h = harness({ status: { running: true, busy: ["a"], onApp: false } });
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    h.answers.ask = 0;
    await h.controller.restart();
    await tick();
    assert.equal(h.updater.installed, 0);
    h.status.value = { running: true, busy: [], onApp: false };
    await tick();
    assert.equal(h.updater.installed, 1);
    h.controller.stop();
  });

  it("offers only Install now when an older daemon can't say", async () => {
    const h = harness({ status: { running: true, busy: undefined, onApp: false } });
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    h.answers.ask = 0;
    await h.controller.restart();
    assert.deepEqual(h.asked[0].buttons, ["Install now", "Cancel"]);
    assert.equal(h.updater.installed, 1);
    h.controller.stop();
  });

  it("installs from the toast's Restart button", async () => {
    const h = harness();
    h.answers.toast = 1;
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    await tick();
    assert.equal(h.updater.installed, 1);
    h.controller.stop();
  });

  it("runs the quit checks before installing, and a cancelled check installs nothing", async () => {
    const order: string[] = [];
    let allow = false;
    const h = harness({
      prepareQuit: async () => {
        order.push("prepare");
        return allow;
      }
    });
    h.updater.quitAndInstall = () => void order.push("install");
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    await h.controller.restart();
    assert.deepEqual(order, ["prepare"], "Cancel must not start the installer");
    allow = true;
    await h.controller.restart();
    assert.deepEqual(order, ["prepare", "prepare", "install"], "a later Restart to update still works");
    h.controller.stop();
  });

  it("calls the recovery hook when the install fails after the windows were shut down", async () => {
    const failures: string[] = [];
    const h = harness({ prepareQuit: async () => true, installFailed: (message) => void failures.push(message) });
    h.updater.quitAndInstall = () => void h.updater.emit("error", new Error("pkexec exited with code 126"));
    await h.controller.start();
    h.updater.emit("update-downloaded", { version: "1.1.0" });
    await h.controller.restart();
    assert.deepEqual(failures, ["pkexec exited with code 126"]);
    h.controller.stop();
  });

  it("shows the release page instead of installing on an unsigned Mac", async () => {
    const h = harness({ platform: "darwin", signed: false });
    h.answers.toast = 3;
    await h.controller.start();
    assert.equal(h.updater.autoDownload, false);
    h.updater.emit("update-available", { version: "1.1.0" });
    await tick();
    assert.deepEqual(h.controller.state, { kind: "manual", version: "1.1.0", url: "https://github.com/Import-Star/argus/releases/tag/v1.1.0" });
    assert.match(h.toasts[0].message, /A new version of Argus Desktop is available: 1.1.0/);
    assert.deepEqual(h.opened, ["https://github.com/Import-Star/argus/releases/tag/v1.1.0"]);
    await h.controller.restart();
    assert.equal(h.updater.installed, 0);
    h.controller.stop();
  });

  it("downloads on a signed Mac", async () => {
    const h = harness({ platform: "darwin", signed: true });
    await h.controller.start();
    assert.equal(h.updater.autoDownload, true);
    h.controller.stop();
  });
});

// The built daemon answers "busy" (npm run compile first), on a private socket and a temporary home.
const daemonScript = path.resolve("out", "chat", "daemon.js");
describe("the built daemon's busy request", { skip: !fs.existsSync(daemonScript) && "out/chat/daemon.js isn't built" }, () => {
  it("lists no busy chat when it holds none", async () => {
    const { spawn } = await import("node:child_process");
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "argus-busy-"));
    const socket = process.platform === "win32" ? String.raw`\\.\pipe\argus-busy-${process.pid}-${Date.now()}` : path.join(home, "b.sock");
    const child = spawn(process.execPath, [daemonScript], { stdio: "ignore", windowsHide: true, env: { ...process.env, HOME: home, USERPROFILE: home, ARGUS_CHAT_SOCKET: socket } });
    const saved = { socket: process.env.ARGUS_CHAT_SOCKET, home: process.env.HOME, profile: process.env.USERPROFILE };
    try {
      process.env.ARGUS_CHAT_SOCKET = socket;
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      const deadline = Date.now() + 15_000;
      let result: DaemonStatus = { running: false };
      while (Date.now() < deadline) {
        result = await queryDaemonStatus(2000);
        if (result.running) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.deepEqual(result, { running: true, busy: [], onApp: false, open: 0 });
    } finally {
      for (const [key, value] of [["ARGUS_CHAT_SOCKET", saved.socket], ["HOME", saved.home], ["USERPROFILE", saved.profile]] as const) {
        value === undefined ? delete process.env[key] : (process.env[key] = value);
      }
      child.kill();
      await new Promise((resolve) => setTimeout(resolve, 300));
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
