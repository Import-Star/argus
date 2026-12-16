import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { modelSettingsKey, readClaudeSettings } from "../src/services/claudeSettings.ts";

// Points the user settings file at a temp home so the real ~/.claude/settings.json is never read.
function withSettings(user: object, run: (cwd: string) => void): void {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "argus-settings-"));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "argus-cwd-"));
  fs.mkdirSync(path.join(home, ".claude"));
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify(user));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    run(cwd);
  } finally {
    Object.assign(process.env, saved);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

describe("modelSettingsKey", () => {
  const keys = ["claude-opus-5", "claude-opus-5-5", "claude-sonnet-5", "claude-sonnet-5-5", "claude-fable-5-2"];

  it("matches a full model ID", () => {
    assert.equal(modelSettingsKey("claude-opus-5", keys), "claude-opus-5");
  });

  it("matches an alias to the newest version of that model", () => {
    assert.equal(modelSettingsKey("sonnet", keys), "claude-sonnet-5-5");
    assert.equal(modelSettingsKey("opus[1m]", keys), "claude-opus-5-5");
  });

  it("finds nothing for a model with no entry", () => {
    assert.equal(modelSettingsKey("haiku", keys), undefined);
    assert.equal(modelSettingsKey("default", keys), undefined);
  });
});

describe("readClaudeSettings effort", () => {
  const modelSettings = { "claude-opus-5-5": { effortLevel: "low" }, "claude-sonnet-5-5": { effortLevel: "medium" } };

  it("uses the chosen model's own effort over the old top-level one", () => {
    withSettings({ model: "sonnet", effortLevel: "xhigh", modelSettings }, (cwd) => {
      assert.equal(readClaudeSettings(cwd).effort, "medium");
    });
  });

  it("passes no effort when the model has no entry, so the CLI picks it", () => {
    withSettings({ effortLevel: "xhigh", modelSettings }, (cwd) => {
      assert.equal(readClaudeSettings(cwd).effort, undefined);
    });
  });

  it("keeps the top-level effort when there is no modelSettings", () => {
    withSettings({ model: "sonnet", effortLevel: "high" }, (cwd) => {
      assert.equal(readClaudeSettings(cwd).effort, "high");
    });
  });
});
