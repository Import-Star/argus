import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareVersions, isNewerBuild } from "../src/chat/buildOrder.ts";

describe("compareVersions", () => {
  it("orders numerically, not as text", () => {
    assert.ok(compareVersions("0.10.0", "0.9.0")! > 0);
    assert.ok(compareVersions("1.0.0", "0.99.99")! > 0);
    assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
  });
  it("puts a release above its prerelease", () => {
    assert.ok(compareVersions("1.0.0", "1.0.0-beta.1")! > 0);
    assert.ok(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")! < 0);
  });
  it("gives no answer when a side isn't a version", () => {
    assert.equal(compareVersions(undefined, "1.0.0"), undefined);
    assert.equal(compareVersions("dev", "1.0.0"), undefined);
  });
});

describe("isNewerBuild", () => {
  it("prefers the higher version even when it was built earlier", () => {
    assert.equal(isNewerBuild({ version: "0.25.0", builtAt: 1 }, { version: "0.24.0", builtAt: 99 }), true);
    assert.equal(isNewerBuild({ version: "0.23.0", builtAt: 99 }, { version: "0.24.0", builtAt: 1 }), false);
  });
  it("falls back to build time for equal or missing versions", () => {
    assert.equal(isNewerBuild({ version: "0.24.0", builtAt: 2 }, { version: "0.24.0", builtAt: 1 }), true);
    assert.equal(isNewerBuild({ version: "0.24.0", builtAt: 1 }, { version: "0.24.0", builtAt: 1 }), false);
    assert.equal(isNewerBuild({ builtAt: 2 }, { builtAt: 1 }), true);
    assert.equal(isNewerBuild({ builtAt: 1 }, { builtAt: 2 }), false);
  });
  it("treats a versioned build as newer than an unversioned one whatever the build times", () => {
    assert.equal(isNewerBuild({ version: "0.1.0", builtAt: 1 }, { builtAt: 2 }), true);
    assert.equal(isNewerBuild({ builtAt: 2 }, { version: "0.25.0", builtAt: 1 }), false);
    assert.equal(isNewerBuild({ builtAt: 1 }, { version: "9.0.0", builtAt: 2 }), false);
  });
});
