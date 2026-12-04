// What a terminal runs: the shell, its arguments, the environment and the folder, from what an extension passed
// to createTerminal and the desktop settings. Pure (no node-pty, no Electron) so it is unit-tested.
import path from "node:path";

// The wire form of createTerminal's options (the extension host sends it, main resolves it).
export interface TerminalSpec {
  name?: string;
  // Folder path; the host turned a Uri into its fsPath.
  cwd?: string;
  // A null value removes the variable (VS Code's rule).
  env?: Record<string, string | null | undefined>;
  strictEnv?: boolean;
  shellPath?: string;
  shellArgs?: string[] | string;
}

export interface TerminalSettings {
  shell?: string;
  args?: string[];
}

export interface Launch {
  file: string;
  args: string[] | string;
  cwd: string;
  env: Record<string, string>;
}

export interface LaunchContext {
  platform: string;
  env: Record<string, string | undefined>;
  home: string;
  // First workspace folder of the window, if any.
  folder?: string;
  // Is an executable on PATH? (Windows picks pwsh over powershell.exe by it.)
  hasCommand(name: string): boolean;
  isDirectory(folder: string): boolean;
}

// Variables the app itself uses that a shell should never inherit.
const NOT_INHERITED = ["ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE"];

export function defaultShell(context: Pick<LaunchContext, "platform" | "env" | "hasCommand">): { file: string; args: string[] } {
  if (context.platform === "win32") {
    return { file: context.hasCommand("pwsh") ? "pwsh.exe" : "powershell.exe", args: [] };
  }
  const shell = context.env.SHELL?.trim();
  // macOS terminals start login shells (the dock gives apps a bare environment); Linux ones inherit the session's.
  return { file: shell || (context.platform === "darwin" ? "/bin/zsh" : "/bin/bash"), args: context.platform === "darwin" ? ["-l"] : [] };
}

export function resolveLaunch(spec: TerminalSpec, settings: TerminalSettings, context: LaunchContext): Launch {
  const configured = settings.shell?.trim();
  let file: string;
  let args: string[] | string;
  if (spec.shellPath) {
    file = spec.shellPath;
    args = spec.shellArgs ?? [];
  } else if (configured) {
    file = configured;
    args = spec.shellArgs ?? settings.args ?? [];
  } else {
    const found = defaultShell(context);
    file = found.file;
    args = spec.shellArgs ?? found.args;
  }

  const base: Record<string, string> = {};
  if (!spec.strictEnv) {
    for (const [key, value] of Object.entries(context.env)) {
      if (value !== undefined && !NOT_INHERITED.includes(key)) {
        base[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(spec.env ?? {})) {
    if (value === null || value === undefined) {
      delete base[key];
    } else {
      base[key] = String(value);
    }
  }
  // Terminal capabilities: xterm.js does colour and the rest. Not set when strictEnv leaves the environment alone.
  if (!spec.strictEnv) {
    base.TERM = "xterm-256color";
    base.COLORTERM = "truecolor";
    base.TERM_PROGRAM = "Argus";
  }

  let cwd = spec.cwd && path.isAbsolute(spec.cwd) ? spec.cwd : context.folder ?? context.home;
  if (!context.isDirectory(cwd)) {
    cwd = context.folder && context.isDirectory(context.folder) ? context.folder : context.home;
  }
  return { file, args, cwd, env: base };
}

// Extra text after the process ends, on a line of its own.
export function exitNotice(code: number | undefined): string {
  return `\r\n\x1b[2m[Process exited${code === undefined ? "" : ` with code ${code}`}]\x1b[0m\r\n`;
}

// The newest `limit` characters of the output kept to redraw a terminal the window page lost.
export class Scrollback {
  private chunks: string[] = [];
  private size = 0;

  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  add(data: string): void {
    this.chunks.push(data);
    this.size += data.length;
    while (this.size > this.limit && this.chunks.length > 1) {
      this.size -= this.chunks.shift()!.length;
    }
  }

  text(): string {
    return this.chunks.join("").slice(-this.limit);
  }
}
