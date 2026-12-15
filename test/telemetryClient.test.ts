import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dailyActiveDue, PostHogClient, telemetryConfig, versionEvent } from "../src/services/telemetryClient.ts";

describe("telemetryConfig", () => {
  it("sends nothing from a build without the key the publish workflow adds", () => {
    assert.equal(telemetryConfig({ name: "argus-control-center" }), undefined);
    assert.equal(telemetryConfig({ argusTelemetry: { posthogKey: "", posthogHost: "https://eu.i.posthog.com" } }), undefined);
    assert.equal(telemetryConfig({ argusTelemetry: { posthogKey: "phc_abc", posthogHost: "http://eu.i.posthog.com" } }), undefined);
  });

  it("reads the key and host, without a trailing slash", () => {
    assert.deepEqual(telemetryConfig({ argusTelemetry: { posthogKey: "phc_abc", posthogHost: "https://eu.i.posthog.com/" } }), {
      key: "phc_abc",
      host: "https://eu.i.posthog.com"
    });
  });
});

describe("versionEvent and dailyActiveDue", () => {
  it("tells a first install from an update and from a restart", () => {
    assert.equal(versionEvent(undefined, "1.0.0")?.event, "extension_installed");
    assert.deepEqual(versionEvent("0.9.0", "1.0.0"), { event: "extension_updated", properties: { from_version: "0.9.0" } });
    assert.equal(versionEvent("1.0.0", "1.0.0"), undefined);
  });

  it("sends the active event once per UTC day", () => {
    assert.equal(dailyActiveDue(undefined, new Date("2026-12-15T23:59:00Z")), "2026-12-15");
    assert.equal(dailyActiveDue("2026-12-15", new Date("2026-12-15T08:00:00Z")), undefined);
    assert.equal(dailyActiveDue("2026-12-15", new Date("2026-12-16T00:01:00Z")), "2026-12-16");
  });
});

describe("PostHogClient", () => {
  it("sends one batch without person profiles, and drops events when the request fails", async () => {
    const sent: { url: string; body: any }[] = [];
    let fail = false;
    const client = new PostHogClient({ key: "phc_abc", host: "https://eu.i.posthog.com" }, "machine-1", { argus_version: "1.0.0" }, async (url, body) => {
      if (fail) {
        throw new Error("offline");
      }
      sent.push({ url, body: JSON.parse(body) });
    });
    client.capture("extension_active");
    client.capture("command_run", { command: "argus.chat.new" });
    await client.flush();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, "https://eu.i.posthog.com/batch/");
    assert.equal(sent[0].body.api_key, "phc_abc");
    assert.deepEqual(
      sent[0].body.batch.map((item: any) => [item.event, item.distinct_id, item.properties.argus_version, item.properties.command, item.properties.$process_person_profile]),
      [
        ["extension_active", "machine-1", "1.0.0", undefined, false],
        ["command_run", "machine-1", "1.0.0", "argus.chat.new", false]
      ]
    );

    fail = true;
    client.capture("extension_active");
    await client.flush();
    fail = false;
    await client.flush();
    assert.equal(sent.length, 1);
  });

  it("sends nothing after clear", async () => {
    let calls = 0;
    const client = new PostHogClient({ key: "phc_abc", host: "https://eu.i.posthog.com" }, "machine-1", {}, async () => {
      calls++;
    });
    client.capture("extension_active");
    client.clear();
    await client.flush();
    assert.equal(calls, 0);
  });
});
