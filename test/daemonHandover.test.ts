import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { DAEMON_PROTOCOL, encodeFrame, frameReader, type HelloResult } from "../src/chat/daemonProtocol.ts";

// Starts the built daemon (npm run compile) on a private socket and a temporary home, never the real one.
const script = path.resolve("out", "chat", "daemon.js");
const version = (JSON.parse(fs.readFileSync("package.json", "utf8")) as { version: string }).version;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, check: () => T | undefined | Promise<T | undefined>, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await sleep(100);
  }
}

describe("daemon build order", { skip: !fs.existsSync(script) && "out/chat/daemon.js isn't built" }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "argus-daemon-"));
  const socketPath = process.platform === "win32" ? String.raw`\\.\pipe\argus-test-${process.pid}-${Date.now()}` : path.join(home, "t.sock");
  const marker = path.join(home, "handover.txt");
  const next = path.join(home, "next.js");
  let child: ChildProcess | undefined;
  let exited = false;

  async function hello(extra: Record<string, unknown>): Promise<HelloResult> {
    const { token } = JSON.parse(fs.readFileSync(path.join(home, ".claude", "argus", "chat-daemon.json"), "utf8")) as { token: string };
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const connection = net.connect(socketPath);
      connection.once("connect", () => resolve(connection));
      connection.once("error", reject);
    });
    try {
      return await new Promise<HelloResult>((resolve, reject) => {
        socket.on("data", frameReader((frame) => resolve((frame as { result: HelloResult }).result)));
        socket.once("error", reject);
        socket.write(encodeFrame({ id: 1, op: "hello", token, protocol: DAEMON_PROTOCOL, build: "other-build", script: next, executable: process.execPath, ...extra } as never));
      });
    } finally {
      socket.destroy();
    }
  }

  before(async () => {
    fs.writeFileSync(next, `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
    child = spawn(process.execPath, [script], {
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, HOME: home, USERPROFILE: home, ARGUS_CHAT_SOCKET: socketPath }
    });
    child.once("exit", () => (exited = true));
    // The daemon writes the file in place, so wait until it holds the whole token, not just until it exists.
    await until("the daemon's info file", () => {
      try {
        const info = JSON.parse(fs.readFileSync(path.join(home, ".claude", "argus", "chat-daemon.json"), "utf8")) as { token?: unknown };
        return typeof info.token === "string" ? true : undefined;
      } catch {
        return undefined;
      }
    });
  });

  after(() => {
    child?.kill();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("reports its version and ignores an older version built later", async () => {
    const answer = await hello({ builtAt: Date.now() + 60_000, version: "0.0.1" });
    assert.equal(answer.version, version);
    await sleep(1500);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(exited, false);
  });

  it("hands over to a newer version with the executable the frame names", async () => {
    await hello({ builtAt: 1, version: "999.0.0" });
    await until("the hand-over script", () => (fs.existsSync(marker) ? true : undefined));
    await until("the old daemon to exit", () => (exited ? true : undefined));
  });
});
