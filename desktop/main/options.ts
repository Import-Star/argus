// Command line of the desktop app: `electron out/desktop/main.js [--folder <path>]`.
import path from "node:path";

export interface DesktopOptions {
  folder?: string;
}

// Electron may move switches in front of the app path when it hands a second launch's command line to the running
// instance (`electron --folder --secure-schemes=... out/desktop/main.js C:\work`), so `--folder` also finds its value
// after other switches and the app's own script. `--folder=<path>` is unambiguous and preferred.
export function parseArgs(argv: readonly string[], cwd = process.cwd()): DesktopOptions {
  const options: DesktopOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--folder") {
      for (let j = i + 1; j < argv.length; j++) {
        const next = argv[j];
        if (next.startsWith("--") || /\.(?:[cm]?js|asar)$/i.test(next) || /^argus:\/\//i.test(next)) {
          continue;
        }
        options.folder = path.resolve(cwd, next);
        break;
      }
    } else if (arg.startsWith("--folder=")) {
      options.folder = path.resolve(cwd, arg.slice("--folder=".length));
    }
  }
  return options;
}
