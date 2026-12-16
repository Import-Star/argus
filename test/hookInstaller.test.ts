import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { hookedEvents, hostIdFor, otherLiveHosts, refreshHookScript, registerHost, trackingProblem, unregisterHost } from "../src/services/HookInstaller.ts";

const ours = (command = '"/usr/bin/node" --no-warnings "/home/me/.claude/argus/session-tracker.ts"') => [{ hooks: [{ type: "command" as const, command }] }];

describe("hookedEvents", () => {
  it("finds nothing in empty settings", () => {
    assert.deepEqual(hookedEvents({}), []);
  });
  it("lists only events with an Argus hook", () => {
    const settings = { hooks: { SessionStart: ours(), Stop: ours("echo other"), UserPromptSubmit: ours("C:\Users\Me\.claude\argus\session-tracker.ts") } };
    assert.deepEqual(hookedEvents(settings), ["SessionStart", "UserPromptSubmit"]);
  });
  it("ignores events Argus doesn't use", () => {
    assert.deepEqual(hookedEvents({ hooks: { PreCompact: ours() } }), []);
  });
});

const EVENT_NAMES = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Notification", "Stop", "SubagentStart", "SubagentStop", "SessionEnd"];
const allHooked = (command?: string, toolMatcher = "Bash|PowerShell") => ({
  hooks: Object.fromEntries(EVENT_NAMES.map((event) => [event, event === "PostToolUse" ? [{ ...ours(command)[0], matcher: toolMatcher }] : ours(command)]))
});

describe("trackingProblem", () => {
  it("reports tracking off when nothing is hooked", () => {
    assert.equal(trackingProblem({}), "off");
  });
  it("reports a partial setup when a newer Argus hooks more events", () => {
    assert.equal(trackingProblem({ hooks: { SessionStart: ours(), Stop: ours() } }, () => true), "partial");
  });
  it("reports a partial setup when PostToolUse still only matches Bash, so PowerShell PRs would be missed", () => {
    assert.equal(trackingProblem(allHooked(undefined, "Bash"), () => true), "partial");
  });
  it("reports a missing Node when the hooks' Node is gone", () => {
    assert.equal(trackingProblem(allHooked(), () => false), "node-missing");
    assert.equal(trackingProblem(allHooked(), () => true), undefined);
  });
  it("can't check a bare node on PATH, so trusts it", () => {
    assert.equal(trackingProblem(allHooked('"node" --no-warnings "/home/me/.claude/argus/session-tracker.ts"'), () => false), undefined);
  });
});

describe("refreshHookScript", () => {
  const setup = (installed?: string, marker?: string) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-hook-"));
    const source = path.join(root, "source.ts");
    const dir = path.join(root, "argus");
    fs.writeFileSync(source, "new");
    fs.mkdirSync(dir);
    if (installed !== undefined) fs.writeFileSync(path.join(dir, "session-tracker.ts"), installed);
    if (marker !== undefined) fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module", version: marker }));
    return { source, dir, read: () => fs.readFileSync(path.join(dir, "session-tracker.ts"), "utf8") };
  };
  it("leaves a current script alone", () => {
    const { source, dir } = setup("new", "0.4.1");
    assert.equal(refreshHookScript(source, dir, "0.4.1"), "current");
  });
  it("replaces an older script and records the version", () => {
    const { source, dir, read } = setup("old");
    assert.equal(refreshHookScript(source, dir, "0.4.2"), "updated");
    assert.equal(read(), "new");
    const marker = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    assert.deepEqual(marker, { private: true, type: "module", version: "0.4.2" });
    assert.deepEqual(fs.readdirSync(dir).sort(), ["package.json", "session-tracker.ts"]);
  });
  it("installs a missing script", () => {
    const { source, dir, read } = setup();
    assert.equal(refreshHookScript(source, dir, "0.4.2"), "updated");
    assert.equal(read(), "new");
  });
  it("never replaces a script from a newer Argus", () => {
    const { source, dir, read } = setup("from 0.10", "0.10.0");
    assert.equal(refreshHookScript(source, dir, "0.9.9"), "newer");
    assert.equal(read(), "from 0.10");
  });
});

describe("host markers", () => {
  // HookInstaller reads the home folder on each call, so a temporary one isolates the markers.
  const withHome = async (run: (home: string) => void | Promise<void>) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "argus-hosts-"));
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    try {
      await run(home);
    } finally {
      process.env.HOME = saved.HOME;
      process.env.USERPROFILE = saved.USERPROFILE;
      if (saved.HOME === undefined) delete process.env.HOME;
      if (saved.USERPROFILE === undefined) delete process.env.USERPROFILE;
      fs.rmSync(home, { recursive: true, force: true });
    }
  };

  it("sees another host only while its install folder exists", async () => {
    await withHome((home) => {
      const install = path.join(home, "app");
      fs.mkdirSync(install);
      registerHost({ id: "a", label: "VS Code", version: "1.0.0", installPath: path.join(home, "ext-a") });
      registerHost({ id: "b", label: "Argus Desktop", version: "1.0.0", installPath: install });
      assert.deepEqual(otherLiveHosts("a").map((host) => host.id), ["b"]);
      assert.deepEqual(otherLiveHosts("b"), [], "a's install folder doesn't exist");
      fs.rmSync(install, { recursive: true });
      assert.deepEqual(otherLiveHosts("a"), []);
    });
  });

  it("unregisters a host and tolerates a missing or broken hosts folder", async () => {
    await withHome((home) => {
      assert.deepEqual(otherLiveHosts("a"), []);
      registerHost({ id: "a", label: "x", version: "1", installPath: home });
      registerHost({ id: "b", label: "y", version: "1", installPath: home });
      fs.writeFileSync(path.join(home, ".claude", "argus", "hosts", "junk.json"), "{not json");
      assert.deepEqual(otherLiveHosts("a").map((host) => host.id), ["b"]);
      unregisterHost("b");
      assert.deepEqual(otherLiveHosts("a"), []);
      unregisterHost("b");
    });
  });

  it("gives each editor's extensions folder its own id", () => {
    const a = hostIdFor(path.join(os.tmpdir(), ".vscode", "extensions", "x-1.0.0"));
    assert.equal(a, hostIdFor(path.join(os.tmpdir(), ".vscode", "extensions", "x-1.0.1")));
    assert.notEqual(a, hostIdFor(path.join(os.tmpdir(), ".cursor", "extensions", "x-1.0.0")));
  });
});
