import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { recordNewestScript, scriptToStart } from "../src/chat/daemonBuild.ts";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "argus-daemon-build-"));
  const older = path.join(dir, "older.js");
  const newer = path.join(dir, "newer.js");
  fs.writeFileSync(older, "");
  fs.writeFileSync(newer, "");
  return { file: path.join(dir, "newest.json"), older: { script: older, builtAt: 1 }, newer: { script: newer, builtAt: 2 } };
}

describe("scriptToStart", () => {
  it("starts the newer build another window handed over to, so an older window can't bring its own back", () => {
    const { file, older, newer } = setup();
    recordNewestScript(file, newer);
    recordNewestScript(file, older);
    assert.equal(scriptToStart(file, older).script, newer.script);
    assert.equal(scriptToStart(file, newer).script, newer.script);
  });

  it("starts its own script when nothing newer is recorded or the newer one was removed", () => {
    const { file, older, newer } = setup();
    assert.equal(scriptToStart(file, older).script, older.script);
    recordNewestScript(file, newer);
    fs.rmSync(newer.script);
    assert.equal(scriptToStart(file, older).script, older.script);
    recordNewestScript(file, older);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).script, older.script);
  });

  it("orders by version before file time, so an older version installed later isn't started", () => {
    const { file, older, newer } = setup();
    const release = { ...older, version: "0.32.0" };
    const installedLater = { ...newer, version: "0.31.0" };
    recordNewestScript(file, release);
    recordNewestScript(file, installedLater);
    assert.equal(scriptToStart(file, installedLater).script, release.script);
    assert.equal(scriptToStart(file, release).script, release.script);
  });

  it("keeps the executable recorded with the script, unless it was removed", () => {
    const { file, older, newer } = setup();
    recordNewestScript(file, { ...newer, executable: process.execPath });
    assert.equal(scriptToStart(file, older).executable, process.execPath);
    recordNewestScript(file, { ...newer, executable: newer.script + "-gone" });
    assert.deepEqual([scriptToStart(file, older).script, scriptToStart(file, older).executable], [newer.script, undefined]);
  });
});
