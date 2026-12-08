import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { createProject, notesDir } from "../src/services/argusProjects.ts";
import { buildOverview } from "../src/services/projectOverview.ts";

describe("buildOverview", () => {
  it("lists MEMORY.md first, then the other notes by name, and counts the instructions", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-overview-"));
    const project = createProject({ name: "Acme", goal: "Ship it", folders: [] }, root);
    for (const name of ["zeta.md", "alpha.md", "MEMORY.md"]) {
      fs.writeFileSync(path.join(notesDir(project.id, root), name), "x");
    }
    fs.writeFileSync(path.join(root, project.id, "instructions.md"), "12345");
    const overview = buildOverview(project, [], root);
    assert.deepEqual(overview.notes.map((note) => note.name), ["MEMORY.md", "alpha.md", "zeta.md"]);
    assert.equal(overview.instructions.chars, 5);
    fs.rmSync(root, { recursive: true });
  });
});
