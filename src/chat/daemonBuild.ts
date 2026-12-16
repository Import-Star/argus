import * as fs from "fs";

// The VS Code extension and the desktop app each ship their own copy of the chat daemon script, and every window that
// finds nothing running starts one. If a window started its own older copy after a newer one had taken over, the newer
// window would ask it to hand over again, and the two would swap forever, dropping every chat each time. So the newest
// script any daemon has run is recorded, and a window starts that one when it's newer than its own.
export interface DaemonScript {
  script: string;
  builtAt: number;
}

export function readNewestScript(file: string): DaemonScript | undefined {
  try {
    const { script, builtAt } = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<DaemonScript>;
    return typeof script === "string" && typeof builtAt === "number" ? { script, builtAt } : undefined;
  } catch {
    return undefined;
  }
}

// Records `own` unless a newer script that still exists is already recorded.
export function recordNewestScript(file: string, own: DaemonScript): void {
  const recorded = readNewestScript(file);
  if (recorded && recorded.builtAt >= own.builtAt && recorded.script !== own.script && fs.existsSync(recorded.script)) {
    return;
  }
  fs.writeFileSync(file, JSON.stringify(own));
}

// The script a window should start: the recorded one if it's newer than the window's own and still on disk, else its own.
export function scriptToStart(file: string, own: DaemonScript): string {
  const recorded = readNewestScript(file);
  return recorded && recorded.builtAt > own.builtAt && fs.existsSync(recorded.script) ? recorded.script : own.script;
}
