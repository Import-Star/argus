// First run: offer to copy the argus.* settings from VS Code's user settings.json (also Insiders). Pure parts here;
// main shows the question and writes the keys through the SettingsStore (so the user file keeps its own formatting).
import path from "node:path";
import { parseJsonc } from "./settingsStore.ts";
import type { Flat } from "./settingsStore.ts";

export interface PathEnv {
  platform: string;
  home: string;
  appData?: string;
  xdgConfigHome?: string;
}

// The user settings.json of each VS Code build that may exist on this computer.
export function vscodeSettingsPaths(env: PathEnv): string[] {
  const builds = ["Code", "Code - Insiders"];
  const join = env.platform === "win32" ? path.win32.join : path.posix.join;
  const base =
    env.platform === "win32"
      ? env.appData ?? join(env.home, "AppData", "Roaming")
      : env.platform === "darwin"
        ? join(env.home, "Library", "Application Support")
        : env.xdgConfigHome ?? join(env.home, ".config");
  return builds.map((build) => join(base, build, "User", "settings.json"));
}

// The argus.* keys (JSONC allowed). Unparseable text gives {}.
export function argusSettingsFrom(text: string): Flat {
  const parsed = parseJsonc(text);
  return Object.fromEntries(Object.entries(parsed ?? {}).filter(([key]) => key.startsWith("argus.")));
}

// Keys from several files; the first file that has a key wins (stable VS Code before Insiders).
export function mergeImports(files: readonly string[]): Flat {
  const out: Flat = {};
  for (const text of files) {
    for (const [key, value] of Object.entries(argusSettingsFrom(text))) {
      if (!(key in out)) {
        out[key] = value;
      }
    }
  }
  return out;
}

export const IMPORT_ANSWER_KEY = "argus.desktop.settingsImportAnswered";
