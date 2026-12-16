import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { EffortLevel, PermissionMode } from "../chat/protocol";

type SettingsFile = { model?: string; effortLevel?: EffortLevel; modelSettings?: Record<string, { effortLevel?: EffortLevel }>; permissions?: { defaultMode?: PermissionMode }; remoteControlAtStartup?: boolean };

// Same precedence as Claude Code: user, then project, then local project settings.
export function readClaudeSettings(cwd: string): { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode; remoteControlAtStartup?: boolean } {
  const files = [path.join(os.homedir(), ".claude", "settings.json"), path.join(cwd, ".claude", "settings.json"), path.join(cwd, ".claude", "settings.local.json")];
  const merged: { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode; remoteControlAtStartup?: boolean } = {};
  let modelSettings: SettingsFile["modelSettings"];
  for (const file of files) {
    try {
      const settings = JSON.parse(fs.readFileSync(file, "utf8")) as SettingsFile;
      merged.remoteControlAtStartup = typeof settings.remoteControlAtStartup === "boolean" ? settings.remoteControlAtStartup : merged.remoteControlAtStartup;
      merged.model = settings.model ?? merged.model;
      merged.effort = settings.effortLevel ?? merged.effort;
      modelSettings = settings.modelSettings ? { ...modelSettings, ...settings.modelSettings } : modelSettings;
      merged.permissionMode = settings.permissions?.defaultMode ?? merged.permissionMode;
    } catch {
      // Missing or unreadable settings file: Claude Code skips it too.
    }
  }
  // Claude Code saves the effort picked for each model under modelSettings, and the top-level effortLevel goes stale.
  // When the model can't be matched to an entry, no effort is passed, so the CLI picks the one it would use itself.
  if (modelSettings && Object.keys(modelSettings).length > 0) {
    const key = merged.model && modelSettingsKey(merged.model, Object.keys(modelSettings));
    merged.effort = key ? modelSettings[key]?.effortLevel ?? merged.effort : undefined;
  }
  return merged;
}

// Finds the modelSettings entry for a model given as a full ID ("claude-sonnet-5-5") or an alias ("sonnet", "opus[1m]").
// An alias matches the newest version listed for that family.
export function modelSettingsKey(model: string, keys: string[]): string | undefined {
  const name = model.replace(/\[.*\]$/, "").toLowerCase();
  if (keys.includes(name)) {
    return name;
  }
  const prefix = `claude-${name}-`;
  const version = (key: string) => key.slice(prefix.length).split("-").map(Number);
  const isNewer = (a: number[], b: number[]) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if ((a[i] ?? 0) !== (b[i] ?? 0)) {
        return (a[i] ?? 0) > (b[i] ?? 0);
      }
    }
    return false;
  };
  const family = keys.filter((key) => key.startsWith(prefix) && /^\d+(-\d+)*$/.test(key.slice(prefix.length)));
  return family.reduce<string | undefined>((best, key) => (!best || isNewer(version(key), version(best)) ? key : best), undefined);
}
