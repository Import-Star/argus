// Asks the chat daemon which chats are busy, so an update is not installed over running work. A short-lived client of
// the daemon protocol: hello (as a build that is never newer, so it can't trigger a hand-over), then "busy".
import fs from "node:fs";
import net from "node:net";
import { daemonPaths } from "../../../src/chat/daemonPaths.ts";
import { DAEMON_PROTOCOL, encodeFrame, frameReader } from "../../../src/chat/daemonProtocol.ts";
import type { DaemonStatus } from "./policy.ts";

interface Info {
  token?: string;
  protocol?: number;
  electron?: boolean;
  executable?: string;
}

export function readDaemonInfo(file = daemonPaths().info): Info | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Info;
  } catch {
    return undefined;
  }
}

// One request on a fresh connection. Resolves with the result, or rejects with the daemon's error text.
function request(socketPath: string, frames: Array<Record<string, unknown>>, timeoutMs: number): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    const results: unknown[] = [];
    const finish = (error?: Error) => {
      clearTimeout(timer);
      socket.destroy();
      error ? reject(error) : resolve(results);
    };
    const timer = setTimeout(() => finish(new Error("the chat daemon did not answer")), timeoutMs);
    const read = frameReader((raw) => {
      const frame = raw as { id?: number; ok?: boolean; result?: unknown; error?: string };
      if (typeof frame.id !== "number") {
        return;
      }
      if (!frame.ok) {
        finish(new Error(frame.error ?? "failed"));
        return;
      }
      results[frame.id - 1] = frame.result;
      if (frame.id === frames.length) {
        finish();
      }
    });
    socket.on("data", (chunk) => {
      try {
        read(chunk);
      } catch (error) {
        finish(error as Error);
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("connect", () => frames.forEach((frame, index) => socket.write(encodeFrame({ id: index + 1, ...frame } as never))));
  });
}

function real(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

// True only when this app's own binary runs the daemon: any Electron host (VS Code's too) sets "electron".
export function daemonRunsFromApp(info: Info, execPath = process.execPath): boolean {
  if (info.electron !== true || !info.executable) {
    return false;
  }
  const [a, b] = [real(info.executable), real(execPath)];
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function openChats(hello: unknown): number | undefined {
  const sessions = (hello as { sessions?: unknown } | undefined)?.sessions;
  return Array.isArray(sessions) ? sessions.length : undefined;
}

export async function queryDaemonStatus(timeoutMs = 3000, execPath = process.execPath): Promise<DaemonStatus> {
  const info = readDaemonInfo();
  if (!info?.token) {
    return { running: false };
  }
  const paths = daemonPaths();
  const hello = { op: "hello", token: info.token, protocol: DAEMON_PROTOCOL, build: "argus-desktop-updater", builtAt: 0, script: "" };
  try {
    const [helloResult, busy] = await request(paths.socket, [hello, { op: "busy" }], timeoutMs);
    return { running: true, busy: Array.isArray(busy) ? (busy as string[]) : undefined, onApp: daemonRunsFromApp(info, execPath), open: openChats(helloResult) };
  } catch (error) {
    // Nothing listens (a stale info file): no daemon. An older daemon answers "Unknown op busy": it is there but can't tell.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ECONNREFUSED") {
      return { running: false };
    }
    return { running: true, busy: undefined, onApp: daemonRunsFromApp(info, execPath) };
  }
}
