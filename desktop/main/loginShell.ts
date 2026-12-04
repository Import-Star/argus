// macOS and Linux apps started from the dock or a launcher get a short PATH, not the one the user's shell sets up
// (where `claude`, `node` and `git` live). Before the extension hosts start, ask the user's login shell for its PATH.
// Windows needs nothing: its PATH is already the registry's.
import { execFile } from "node:child_process";

export const PATH_START = "__ARGUS_PATH_START__";
export const PATH_END = "__ARGUS_PATH_END__";

// The PATH between the sentinels in a shell's output (rc files may print anything around it), or undefined.
export function parseShellPath(output: string): string | undefined {
  const start = output.lastIndexOf(PATH_START);
  if (start < 0) {
    return undefined;
  }
  const from = start + PATH_START.length;
  const end = output.indexOf(PATH_END, from);
  if (end < 0) {
    return undefined;
  }
  const value = output.slice(from, end).trim();
  return value.length > 0 && !/[\r\n]/.test(value) ? value : undefined;
}

// The shell's entries first (they are what the user expects), then any the app already had.
export function mergePaths(shellPath: string, current: string | undefined, delimiter: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of [...shellPath.split(delimiter), ...(current ?? "").split(delimiter)]) {
    if (entry && !seen.has(entry)) {
      seen.add(entry);
      out.push(entry);
    }
  }
  return out.join(delimiter);
}

export type ExecFile = (file: string, args: string[], options: { timeout: number; encoding: "utf8"; env: NodeJS.ProcessEnv }, callback: (error: Error | null, stdout: string) => void) => unknown;

// Merges the login shell's PATH into env.PATH. Returns true when it changed. Any failure (no $SHELL, a timeout, a
// shell that prints nothing useful) is silent.
export async function applyLoginShellPath(env: NodeJS.ProcessEnv, platform: string = process.platform, run: ExecFile = execFile as unknown as ExecFile): Promise<boolean> {
  if (platform === "win32") {
    return false;
  }
  const shell = env.SHELL;
  if (!shell) {
    return false;
  }
  const output = await new Promise<string>((resolve) => {
    try {
      run(shell, ["-ilc", `printf '%s' "${PATH_START}${"$"}{PATH}${PATH_END}"`], { timeout: 5000, encoding: "utf8", env: { ...env, TERM: env.TERM ?? "dumb" } }, (error, stdout) => resolve(error && !stdout ? "" : String(stdout ?? "")));
    } catch {
      resolve("");
    }
  });
  const shellPath = parseShellPath(output);
  if (!shellPath) {
    return false;
  }
  const merged = mergePaths(shellPath, env.PATH, ":");
  const changed = merged !== env.PATH;
  env.PATH = merged;
  return changed;
}
