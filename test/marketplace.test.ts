import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { compareVersions, installPlugin, isManaged, parseMarketplace, uninstallPlugin } from "../src/services/marketplace.ts";

describe("compareVersions", () => {
  it("compares each part as a number", () => {
    assert.ok(compareVersions("0.10.0", "0.9.9") > 0);
    assert.equal(compareVersions("1.2.0", "1.2"), 0);
  });
});

describe("parseMarketplace", () => {
  it("drops entries that aren't https or have no sha256", () => {
    const sha256 = "a".repeat(64);
    const entries = parseMarketplace({
      plugins: [
        { id: "ok", name: "OK", version: "1.0.0", url: "https://x/ok.tar.gz", sha256 },
        { id: "http", name: "H", version: "1.0.0", url: "http://x/h.tar.gz", sha256 },
        { id: "nosha", name: "N", version: "1.0.0", url: "https://x/n.tar.gz" }
      ]
    });
    assert.deepEqual(entries.map((entry) => entry.id), ["ok"]);
  });
});

describe("installPlugin", () => {
  it("unpacks a checked archive, refuses a bad checksum, and never touches a folder it didn't install", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "argus-market-"));
    const source = path.join(work, "src");
    const pluginsDir = path.join(work, "plugins");
    fs.mkdirSync(source);
    fs.mkdirSync(pluginsDir);
    fs.writeFileSync(path.join(source, "argus-plugin.json"), JSON.stringify({ id: "demo", main: "index.js", version: "1.0.0" }));
    execFileSync("tar", ["-czf", "../demo.tar.gz", "."], { cwd: source });
    const archive = fs.readFileSync(path.join(work, "demo.tar.gz"));
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(archive)) as typeof fetch;
    try {
      const entry = { id: "demo", name: "Demo", description: "", version: "1.0.0", url: "https://x/demo.tar.gz", sha256 };
      await assert.rejects(installPlugin({ ...entry, sha256: "b".repeat(64) }, pluginsDir), /sha256/);
      const folder = await installPlugin(entry, pluginsDir);
      assert.ok(isManaged(folder));
      assert.deepEqual(fs.readdirSync(pluginsDir), ["demo"]);
      await uninstallPlugin(folder);
      assert.equal(fs.existsSync(folder), false);

      fs.mkdirSync(path.join(pluginsDir, "demo"));
      await assert.rejects(installPlugin(entry, pluginsDir), /wasn't installed from the marketplace/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
