import * as fs from "fs";
import { isNewerBuild, type BuildStamp } from "./buildOrder.ts";

// The VS Code extension and the desktop app each ship their own copy of the chat daemon script, and every window that
// finds nothing running starts one. If a window started its own older copy after a newer one had taken over, the newer
// window would ask it to hand over again, and the two would swap forever, dropping every chat each time. So the newest
// script any daemon has run is recorded, and a window starts that one when it's newer than its own.
// "Newer" is buildOrder's rule, the one daemons hand over by: a second rule here could restart the swapping.
export interface DaemonScript extends BuildStamp {
  script: string;
  // The Node that runs the script, when its host chose one. Without it a window uses its own executable.
  executable?: string;
}

const optionalString = (value: unknown) => (typeof value === "string" ? value : undefined);

export function readNewestScript(file: string): DaemonScript | undefined {
  try {
    const { script, builtAt, version, executable } = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<DaemonScript>;
    return typeof script === "string" && typeof builtAt === "number" ? { script, builtAt, version: optionalString(version), executable: optionalString(executable) } : undefined;
  } catch {
    return undefined;
  }
}

// Records `own` unless a build at least as new, from another script that still exists, is already recorded.
export function recordNewestScript(file: string, own: DaemonScript): void {
  const recorded = readNewestScript(file);
  if (recorded && !isNewerBuild(own, recorded) && recorded.script !== own.script && fs.existsSync(recorded.script)) {
    return;
  }
  const { script, builtAt, version, executable } = own;
  fs.writeFileSync(file, JSON.stringify({ script, builtAt, version, executable }));
}

// What a window should start: the recorded script if it's newer than the window's own and still on disk, else its own.
export function scriptToStart(file: string, own: DaemonScript): DaemonScript {
  const recorded = readNewestScript(file);
  if (!recorded || !isNewerBuild(recorded, own) || !fs.existsSync(recorded.script)) {
    return own;
  }
  return recorded.executable && !fs.existsSync(recorded.executable) ? { ...recorded, executable: undefined } : recorded;
}
