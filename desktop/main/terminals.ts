// The pseudo-terminals of one window, in the main process (node-pty never loads in an extension host or a page).
// Output goes straight to the window page; the extension host only hears about opening, closing and the first
// keystroke. Every process tree is killed when its terminal is closed, its window closes or the app quits.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { killProcessTree } from "../../src/chat/processTree.ts";
import { exitNotice, resolveLaunch, Scrollback } from "../shared/terminal.ts";
import type { Launch, LaunchContext, TerminalSettings, TerminalSpec } from "../shared/terminal.ts";

// The part of node-pty used here (@lydell/node-pty has the same API as microsoft/node-pty).
export interface Pty {
  readonly pid: number;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}
export type SpawnPty = (launch: Launch, size: { cols: number; rows: number }) => Pty;

export interface TerminalSink {
  // To the window page.
  toShell(name: string, params: unknown): void;
  // To the extension host.
  toHost(name: string, params: unknown): void;
}

const SCROLLBACK_CHARS = 200_000;
const FLUSH_MS = 6;

interface Entry {
  pty: Pty;
  scrollback: Scrollback;
  pending: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  interacted: boolean;
  exited: boolean;
  closing: boolean;
}

// The full path of a command found on PATH (with PATHEXT on Windows, where node-pty does not search it), or undefined.
export function resolveCommandOnPath(name: string, env: Record<string, string | undefined> = process.env, platform: string = process.platform): string | undefined {
  const extensions = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD").split(";").filter(Boolean) : [""];
  const hasExtension = platform === "win32" && extensions.some((extension) => name.toLowerCase().endsWith(extension.toLowerCase()));
  const names = hasExtension ? [name] : extensions.map((extension) => name + extension);
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    for (const candidate of names) {
      const file = path.join(dir, candidate);
      try {
        if (dir && fs.statSync(file).isFile()) {
          return file;
        }
      } catch {
        // not here
      }
    }
  }
  return undefined;
}

export function hasCommandOnPath(name: string, env: Record<string, string | undefined> = process.env, platform: string = process.platform): boolean {
  return resolveCommandOnPath(name, env, platform) !== undefined;
}

// node-pty is native; it loads the first time a terminal opens.
export const spawnWithNodePty: SpawnPty = (launch, size) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pty = require("@lydell/node-pty") as typeof import("@lydell/node-pty");
  return pty.spawn(launch.file, launch.args as string[], { name: "xterm-256color", cols: size.cols, rows: size.rows, cwd: launch.cwd, env: launch.env });
};

export class TerminalManager {
  private readonly entries = new Map<string, Entry>();

  private readonly sink: TerminalSink;
  private readonly options: { settings(): TerminalSettings; folder(): string | undefined; spawn?: SpawnPty; context?: Partial<LaunchContext> };

  constructor(sink: TerminalSink, options: { settings(): TerminalSettings; folder(): string | undefined; spawn?: SpawnPty; context?: Partial<LaunchContext> }) {
    this.sink = sink;
    this.options = options;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get size(): number {
    return this.entries.size;
  }

  create(id: string, spec: TerminalSpec, size = { cols: 80, rows: 24 }): { file: string } {
    const context: LaunchContext = {
      platform: process.platform,
      env: process.env,
      home: os.homedir(),
      folder: this.options.folder(),
      hasCommand: (name) => hasCommandOnPath(name),
      isDirectory: (folder) => {
        try {
          return fs.statSync(folder).isDirectory();
        } catch {
          return false;
        }
      },
      ...this.options.context
    };
    const launch = resolveLaunch(spec, this.options.settings(), context);
    // node-pty on Windows does not search PATHEXT: "powershell" or "pwsh" would be "File not found".
    if (context.platform === "win32" && !/[\/]/.test(launch.file)) {
      launch.file = resolveCommandOnPath(launch.file, launch.env, "win32") ?? launch.file;
    }
    const entry: Entry = { pty: undefined as unknown as Pty, scrollback: new Scrollback(SCROLLBACK_CHARS), pending: "", timer: undefined, interacted: false, exited: false, closing: false };
    try {
      entry.pty = (this.options.spawn ?? spawnWithNodePty)(launch, size);
    } catch (error) {
      throw new Error(`Could not start ${launch.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.entries.set(id, entry);
    entry.pty.onData((data) => this.output(id, entry, data));
    entry.pty.onExit(({ exitCode }) => this.exited(id, entry, exitCode));
    return { file: launch.file };
  }

  // On Windows the process id is 0 until ConPTY has started the shell.
  async pid(id: string, timeoutMs = 3000): Promise<number | undefined> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const entry = this.entries.get(id);
      if (!entry) {
        return undefined;
      }
      if (entry.pty.pid > 0) {
        return entry.pty.pid;
      }
      if (Date.now() > end) {
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  // What the shell page needs to redraw a terminal.
  scrollback(id: string): string {
    const entry = this.entries.get(id);
    return entry ? entry.scrollback.text() + entry.pending : "";
  }

  // Keys from the window page (the person typing), or text from an extension (sendText) when `typed` is false.
  input(id: string, data: string, typed = true): void {
    const entry = this.entries.get(id);
    if (!entry || entry.exited) {
      return;
    }
    if (typed && !entry.interacted) {
      entry.interacted = true;
      this.sink.toHost("terminal.interacted", { id });
    }
    try {
      entry.pty.write(data);
    } catch {
      // The process just ended.
    }
  }

  resize(id: string, cols: number, rows: number): void {
    const entry = this.entries.get(id);
    if (!entry || entry.exited || !(cols > 0) || !(rows > 0)) {
      return;
    }
    try {
      entry.pty.resize(Math.floor(cols), Math.floor(rows));
    } catch {
      // The process just ended.
    }
  }

  // Ends the terminal and its whole process tree. Resolves when the kill has been done.
  async kill(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) {
      return;
    }
    entry.closing = true;
    this.entries.delete(id);
    clearTimeout(entry.timer);
    await this.stop(entry);
  }

  async killAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.kill(id)));
  }

  private async stop(entry: Entry): Promise<void> {
    if (!entry.exited) {
      await killProcessTree(entry.pty.pid).catch(() => {});
      try {
        entry.pty.kill();
      } catch {
        // already gone
      }
    }
  }

  private output(id: string, entry: Entry, data: string): void {
    if (entry.closing) {
      return;
    }
    entry.pending += data;
    entry.timer ??= setTimeout(() => this.flush(id, entry), FLUSH_MS);
  }

  private flush(id: string, entry: Entry): void {
    entry.timer = undefined;
    if (!entry.pending) {
      return;
    }
    const data = entry.pending;
    entry.pending = "";
    entry.scrollback.add(data);
    this.sink.toShell("terminal.data", { id, data });
  }

  private exited(id: string, entry: Entry, code: number): void {
    if (entry.closing || entry.exited) {
      return;
    }
    entry.exited = true;
    clearTimeout(entry.timer);
    this.flush(id, entry);
    this.entries.delete(id);
    this.sink.toShell("terminal.exit", { id, code, notice: exitNotice(code) });
    this.sink.toHost("terminal.exit", { id, code });
  }
}
