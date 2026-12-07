import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { EffortLevel, PermissionMode } from "../chat/protocol";

// Same precedence as Claude Code: user, then project, then local project settings.
export function readClaudeSettings(cwd: string): { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode; remoteControlAtStartup?: boolean } {
  const files = [path.join(os.homedir(), ".claude", "settings.json"), path.join(cwd, ".claude", "settings.json"), path.join(cwd, ".claude", "settings.local.json")];
  const merged: { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode; remoteControlAtStartup?: boolean } = {};
  for (const file of files) {
    try {
      const settings = JSON.parse(fs.readFileSync(file, "utf8")) as { model?: string; effortLevel?: EffortLevel; permissions?: { defaultMode?: PermissionMode }; remoteControlAtStartup?: boolean };
      merged.remoteControlAtStartup = typeof settings.remoteControlAtStartup === "boolean" ? settings.remoteControlAtStartup : merged.remoteControlAtStartup;
      merged.model = settings.model ?? merged.model;
      merged.effort = settings.effortLevel ?? merged.effort;
      merged.permissionMode = settings.permissions?.defaultMode ?? merged.permissionMode;
    } catch {
      // Missing or unreadable settings file: Claude Code skips it too.
    }
  }
  return merged;
}
