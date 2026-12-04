// Command line of the desktop app: `electron out/desktop/main.js [--folder <path>]`.
import path from "node:path";

export interface DesktopOptions {
  folder?: string;
}

export function parseArgs(argv: readonly string[], cwd = process.cwd()): DesktopOptions {
  const options: DesktopOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--folder" && argv[i + 1] && !argv[i + 1].startsWith("--")) {
      options.folder = path.resolve(cwd, argv[++i]);
    } else if (arg.startsWith("--folder=")) {
      options.folder = path.resolve(cwd, arg.slice("--folder=".length));
    }
  }
  return options;
}
