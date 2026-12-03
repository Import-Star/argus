import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { deleteMemory, parseFrontMatter, readProject, removeFromIndex } from "../src/memoryStore.ts";

describe("removeFromIndex", () => {
  it("drops only the lines that link to the file", () => {
    const index = "# Index\n- [A](a.md) — first\n- [B](b.md) — mentions a.md in text\n- [A again](./a.md)\n";
    assert.equal(removeFromIndex(index, "a.md"), "# Index\n- [B](b.md) — mentions a.md in text\n");
  });

  it("keeps Windows line endings", () => {
    assert.equal(removeFromIndex("- [A](a.md)\r\n- [B](b.md)\r\n", "a.md"), "- [B](b.md)\r\n");
  });
});

describe("parseFrontMatter", () => {
  it("reads type from under metadata and strips quotes", () => {
    const fields = parseFrontMatter('---\nname: x\ndescription: "a: b"\nmetadata:\n  type: feedback\n---\nbody\ntype: no');
    assert.deepEqual(fields, { name: "x", description: "a: b", type: "feedback" });
  });
});

describe("readProject and deleteMemory", () => {
  it("flags broken and missing index links, and deleting a memory removes its index line", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "argus-memory-"));
    fs.writeFileSync(path.join(dir, "MEMORY.md"), "- [A](a.md)\n- [Gone](gone.md)\n");
    fs.writeFileSync(path.join(dir, "a.md"), "---\nname: A\n---\n");
    fs.writeFileSync(path.join(dir, "b.md"), "---\nname: B\n---\n");
    const kinds = readProject(dir).problems.map((problem) => `${problem.kind}:${problem.file}`);
    assert.deepEqual(kinds, ["missing-file:gone.md", "not-indexed:b.md"]);

    deleteMemory(dir, "a.md");
    assert.equal(fs.existsSync(path.join(dir, "a.md")), false);
    assert.equal(fs.readFileSync(path.join(dir, "MEMORY.md"), "utf8"), "- [Gone](gone.md)\n");
    assert.throws(() => deleteMemory(dir, "../a.md"));
    assert.throws(() => deleteMemory(dir, "MEMORY.md"));
  });
});
