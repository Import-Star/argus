import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ModelCatalog } from "../src/services/modelCatalog.ts";

function memento(initial: Record<string, unknown> = {}) {
  const data = { ...initial };
  return { data, get: <T>(key: string) => data[key] as T | undefined, update: async (key: string, value: unknown) => void (data[key] = value) };
}

const opus = { value: "opus", displayName: "Opus 5.5", efforts: ["low", "high"] };
const haiku = { value: "haiku", displayName: "Haiku 5.5", efforts: [] };

describe("ModelCatalog", () => {
  it("remembers the last list and tells listeners only when it changes", () => {
    const store = memento();
    const catalog = new ModelCatalog(store, () => []);
    const seen: unknown[] = [];
    catalog.onDidChange((models) => void seen.push(models.map((m) => m.value)));
    catalog.set([opus, haiku]);
    catalog.set([opus, haiku]);
    catalog.set([]);
    assert.deepEqual(seen, [["opus", "haiku"]]);
    assert.deepEqual(new ModelCatalog(store, () => []).list(), [opus, haiku]);
  });

  it("leaves out hidden models by value or display name", () => {
    const catalog = new ModelCatalog(memento({ "argus.models": [opus, haiku] }), () => [" haiku 5.5 "]);
    assert.deepEqual(catalog.list().map((m) => m.value), ["opus"]);
  });

  it("drops malformed and duplicate entries from storage", () => {
    const catalog = new ModelCatalog(memento({ "argus.models": [opus, { value: "opus" }, { displayName: "x" }, null, { value: "sonnet", efforts: [1, "max"] }] }), () => []);
    assert.deepEqual(catalog.list(), [opus, { value: "sonnet", displayName: "sonnet", efforts: ["max"] }]);
  });
});

describe("ModelCatalog loading", () => {
  it("loads the list in the background when it's empty, once at a time", async () => {
    let calls = 0;
    let resolve!: (models: typeof opus[]) => void;
    const catalog = new ModelCatalog(memento(), () => [], () => {
      calls++;
      return new Promise((r) => (resolve = r));
    });
    const seen: string[][] = [];
    catalog.onDidChange((models) => void seen.push(models.map((m) => m.value)));
    assert.deepEqual(catalog.list(), []);
    catalog.list();
    assert.equal(calls, 1);
    resolve([opus]);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(seen, [["opus"]]);
    catalog.list();
    assert.equal(calls, 1);
  });

  it("tries again on the next list() when the loader can't run yet, and backs off after a failure", async () => {
    let ready = false;
    let calls = 0;
    const catalog = new ModelCatalog(memento(), () => [], () => {
      if (!ready) return undefined;
      calls++;
      return Promise.reject(new Error("no claude"));
    });
    catalog.list();
    ready = true;
    catalog.list();
    await new Promise((r) => setImmediate(r));
    catalog.list();
    assert.equal(calls, 1);
  });

  it("doesn't load when it already has a list", () => {
    let calls = 0;
    const catalog = new ModelCatalog(memento({ "argus.models": [opus] }), () => [], () => {
      calls++;
      return Promise.resolve([]);
    });
    catalog.list();
    assert.equal(calls, 0);
  });
});
