// Argus Desktop Explorer (sidebar file tree): sorting, the exclude globs, git-ignored flags, name checks, the lazy tree
// model, file operations and watching. test/desktop/files.mjs runs the real app.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_EXPLORER_EXCLUDE, ExplorerModel, parseExclude, sortEntries, validateName } from "../desktop/shared/explorer.ts";
import type { DirEntry, ListResult } from "../desktop/shared/explorer.ts";
import { ExplorerService, excludeMatcher, isInside, listDirectory } from "../desktop/main/explorer.ts";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "argus-explorer-"));
const touch = (root: string, file: string, text = "x") => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const hasGit = spawnSync("git", ["--version"]).status === 0;

describe("sortEntries", () => {
  it("puts folders first and sorts without regard to case, numbers in order", () => {
    const sorted = sortEntries([
      { name: "b.txt", dir: false },
      { name: "Zeta", dir: true },
      { name: "a.txt", dir: false },
      { name: "alpha", dir: true },
      { name: "file10", dir: false },
      { name: "file2", dir: false }
    ]);
    assert.deepEqual(sorted.map((entry) => entry.name), ["alpha", "Zeta", "a.txt", "b.txt", "file2", "file10"]);
  });
});

describe("exclude globs", () => {
  it("defaults to .git and node_modules, and an empty list hides nothing", () => {
    assert.deepEqual(parseExclude(undefined), DEFAULT_EXPLORER_EXCLUDE);
    assert.deepEqual(parseExclude("nope"), DEFAULT_EXPLORER_EXCLUDE);
    assert.deepEqual(parseExclude([]), []);
    assert.deepEqual(parseExclude(["**/dist", 3, " "]), ["**/dist"]);
    const hidden = excludeMatcher(DEFAULT_EXPLORER_EXCLUDE);
    assert.ok(hidden(".git") && hidden("node_modules") && hidden("packages/a/node_modules") && hidden(".DS_Store"));
    assert.ok(!hidden("src") && !hidden("node_modules.md") && !hidden(".gitignore"));
    assert.ok(!excludeMatcher([])("node_modules"));
  });
});

describe("validateName", () => {
  it("rejects empty names, separators and reserved characters", () => {
    assert.equal(validateName("ok.ts"), undefined);
    assert.equal(validateName(".gitignore"), undefined);
    assert.ok(validateName(""));
    assert.ok(validateName("  "));
    assert.ok(validateName(".."));
    assert.ok(validateName("a/b"));
    assert.ok(validateName("a\\b"));
    assert.ok(validateName("a:b"));
    assert.ok(validateName("trailing.", true));
    assert.equal(validateName("trailing.", false), undefined);
  });
});

describe("isInside", () => {
  it("accepts the folder and what is under it, not a sibling with the same prefix", () => {
    const root = path.resolve("work", "proj");
    assert.ok(isInside(root, [root]));
    assert.ok(isInside(path.join(root, "src", "a.ts"), [root]));
    assert.ok(!isInside(`${root}-other`, [root]));
    assert.ok(!isInside(path.join(root, "..", "x"), [root]));
  });
});

describe("listDirectory", () => {
  it("lists one directory, folders first, without the excluded names", async () => {
    const root = temp();
    try {
      touch(root, "b.txt");
      touch(root, "A.txt");
      touch(root, "src/x.ts");
      touch(root, "node_modules/dep/i.js");
      touch(root, ".git/config");
      const entries = await listDirectory(root, { root, exclude: DEFAULT_EXPLORER_EXCLUDE });
      assert.deepEqual(entries.map((entry) => `${entry.name}${entry.dir ? "/" : ""}`), ["src/", "A.txt", "b.txt"]);
      const all = await listDirectory(root, { root, exclude: [] });
      assert.deepEqual(all.map((entry) => entry.name), [".git", "node_modules", "src", "A.txt", "b.txt"]);
      // Excludes are relative to the folder, so a nested node_modules is hidden too.
      touch(root, "src/node_modules/y.js");
      assert.deepEqual((await listDirectory(path.join(root, "src"), { root, exclude: DEFAULT_EXPLORER_EXCLUDE })).map((entry) => entry.name), ["x.ts"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("flags what git ignores (a file and a folder) when the folder is a repository", { skip: !hasGit }, async () => {
    const root = temp();
    try {
      spawnSync("git", ["init", "-q"], { cwd: root });
      touch(root, ".gitignore", "*.log\nbuild/\n");
      touch(root, "a.log");
      touch(root, "keep.ts");
      touch(root, "build/out.js");
      const entries = await listDirectory(root, { root, exclude: DEFAULT_EXPLORER_EXCLUDE });
      const flags = Object.fromEntries(entries.map((entry) => [entry.name, Boolean(entry.ignored)]));
      assert.deepEqual(flags, { build: true, ".gitignore": false, "a.log": true, "keep.ts": false });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("flags ignored entries of a sub folder, runs git from the workspace root, and finds a nested repository", { skip: !hasGit }, async () => {
    const root = temp();
    try {
      spawnSync("git", ["init", "-q"], { cwd: root });
      touch(root, ".gitignore", "*.log\n");
      touch(root, "sub/deep/a.log");
      touch(root, "sub/deep/b.ts");
      const entries = await listDirectory(path.join(root, "sub", "deep"), { root, exclude: [] });
      assert.deepEqual(Object.fromEntries(entries.map((entry) => [entry.name, Boolean(entry.ignored)])), { "a.log": true, "b.ts": false });
      // The folder being listed is removed while git is still answering: its cwd must not be the folder (EPERM on Windows).
      for (let round = 0; round < 5; round++) {
        const dir = path.join(root, `gone${round}`);
        touch(dir, "x.log");
        const listing = listDirectory(dir, { root, exclude: [] });
        await new Promise((resolve) => setTimeout(resolve, 15));
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 0 });
        await listing.catch(() => undefined);
        assert.ok(!fs.existsSync(dir));
      }
      // A repository nested in a folder that is not one: the fallback to the listed folder still works.
      const outer = temp();
      try {
        const inner = path.join(outer, "proj");
        fs.mkdirSync(inner);
        spawnSync("git", ["init", "-q"], { cwd: inner });
        touch(inner, ".gitignore", "*.log\n");
        touch(inner, "a.log");
        const nested = await listDirectory(inner, { root: outer, exclude: [] });
        assert.equal(nested.find((entry) => entry.name === "a.log")?.ignored, true);
      } finally {
        fs.rmSync(outer, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("flags nothing outside a repository, and fails for a missing directory", async () => {
    const root = temp();
    try {
      touch(root, "a.log");
      assert.ok((await listDirectory(root, { root, exclude: [] })).every((entry) => !entry.ignored));
      await assert.rejects(listDirectory(path.join(root, "missing"), { root, exclude: [] }));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("ExplorerModel", () => {
  // A fake disk: directory path to entries; counts the listings.
  const disk: Record<string, DirEntry[]> = {
    "/p": [{ name: "src", dir: true }, { name: "z.md", dir: false }, { name: "Docs", dir: true }],
    "/p/src": [{ name: "b.ts", dir: false }, { name: "inner", dir: true }, { name: "a.ts", dir: false }],
    "/p/src/inner": [{ name: "deep.ts", dir: false }],
    "/p/Docs": [{ name: "readme.md", dir: false }],
    "/q": [{ name: "q.txt", dir: false }]
  };
  const make = () => {
    const calls: string[] = [];
    let changes = 0;
    const model = new ExplorerModel(async (dir): Promise<ListResult> => {
      calls.push(dir);
      return disk[dir] ?? { error: `no ${dir}` };
    }, () => changes++);
    return { model, calls, changes: () => changes };
  };
  const names = (model: ExplorerModel) => model.rows().map((row) => `${"  ".repeat(row.depth)}${row.name}${row.dir ? "/" : ""}`);

  it("shows a single folder's children at the top level, loading nothing below until a folder opens", async () => {
    const { model, calls } = make();
    model.setRoots(["/p"]);
    await model.load("/p");
    assert.deepEqual(names(model), ["Docs/", "src/", "z.md"]);
    assert.deepEqual(calls, ["/p"]);
    await model.toggle("/p/src", true);
    assert.deepEqual(names(model), ["Docs/", "src/", "  inner/", "  a.ts", "  b.ts", "z.md"]);
    await model.toggle("/p/src", false);
    assert.deepEqual(names(model), ["Docs/", "src/", "z.md"]);
    // A collapsed folder is not watched, so opening it again lists it again (what it had stays on screen meanwhile).
    await model.toggle("/p/src", true);
    assert.deepEqual(calls, ["/p", "/p/src", "/p/src"]);
    // Opening one that is already open does not.
    await model.toggle("/p/src", true);
    assert.deepEqual(calls, ["/p", "/p/src", "/p/src"]);
  });

  it("lists a folder again when a forced load arrives during a listing, so the stale result is not kept", async () => {
    const files = [{ name: "todo.md", dir: false }];
    const held: Array<() => void> = [];
    let listings = 0;
    const model = new ExplorerModel(async (dir): Promise<ListResult> => {
      listings++;
      const snapshot = [...files];
      if (listings === 2) {
        await new Promise<void>((resolve) => held.push(resolve));
      }
      return dir === "/n" ? snapshot : [];
    }, () => undefined);
    model.setRoots(["/n"]);
    await model.load("/n");
    // A change on disk starts a listing that is held; the file lands after it was read.
    model.changedOnDisk("/n");
    files.push({ name: "new.md", dir: false });
    const reopened = model.load("/n", true);
    held[0]();
    await reopened;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(model.rows().map((row) => row.name), ["new.md", "todo.md"]);
    assert.equal(listings, 3);
  });

  it("gives each folder of a workspace a root row", async () => {
    const { model } = make();
    model.setRoots(["/p", "/q"]);
    await model.toggle("/p", true);
    await model.toggle("/q", true);
    const rows = model.rows();
    assert.deepEqual(rows.filter((row) => row.root).map((row) => row.name), ["p", "q"]);
    assert.deepEqual(names(model), ["p/", "  Docs/", "  src/", "  z.md", "q/", "  q.txt"]);
    await model.toggle("/p", false);
    assert.deepEqual(names(model), ["p/", "q/", "  q.txt"]);
  });

  it("opens every folder above a file to show it", async () => {
    const { model } = make();
    model.setRoots(["/p"]);
    assert.equal(await model.reveal("/p/src/inner/deep.ts"), true);
    assert.ok(names(model).includes("    deep.ts"), names(model).join("|"));
    assert.equal(await model.reveal("/elsewhere/x.ts"), false);
    assert.equal(model.canonical("/p/src//inner/deep.ts"), "/p/src/inner/deep.ts");
  });

  it("lists again after a change on disk, and shows a listing error on the folder", async () => {
    const { model, calls } = make();
    model.setRoots(["/p"]);
    await model.load("/p");
    disk["/p"] = [...disk["/p"], { name: "new.txt", dir: false }];
    model.changedOnDisk("/p");
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(names(model).includes("new.txt"));
    assert.equal(calls.filter((call) => call === "/p").length, 2);
    disk["/p"] = disk["/p"].filter((entry) => entry.name !== "new.txt");
    await model.toggle("/p/gone", true);
    assert.equal(model.errors.get("/p/gone"), "no /p/gone");
  });

  it("keeps the open folders that are still under a root when the folders change, and reports what to watch", async () => {
    const { model } = make();
    model.setRoots(["/p"]);
    await model.toggle("/p/src", true);
    await model.toggle("/p/Docs", true);
    assert.deepEqual(model.watched().sort(), ["/p", "/p/Docs", "/p/src"]);
    model.setRoots(["/q"]);
    assert.deepEqual([...model.expanded], []);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(names(model), ["q.txt"]);
  });

  it("keeps a renamed folder and the folders open below it open under the new path", async () => {
    const { model } = make();
    model.setRoots(["/p"]);
    await model.toggle("/p/src", true);
    model.renamed("/p/src", "/p/lib");
    assert.ok(model.expanded.has("/p/lib") && !model.expanded.has("/p/src"));
    assert.ok(!model.children.has("/p/src"));
    model.expanded.add("/p/lib/sub");
    model.renamed("/p/lib", "/p/pkg");
    assert.deepEqual([...model.expanded].sort(), ["/p/pkg", "/p/pkg/sub"]);
  });

  it("restores saved open folders on the first roots and puts the new-file row first in its folder", async () => {
    const { model } = make();
    model.expanded.add("/p/src");
    model.setRoots(["/p"]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(names(model).includes("  a.ts"));
    model.startEdit("new-file", "/p/src");
    const rows = model.rows();
    const at = rows.findIndex((row) => row.editing === "new-file");
    assert.equal(rows[at - 1].name, "src");
    assert.equal(rows[at].depth, 1);
    model.startEdit("rename", "/p/z.md");
    assert.equal(model.rows().find((row) => row.editing === "rename")?.name, "z.md");
    model.endEdit();
    assert.ok(model.rows().every((row) => !row.editing));
    model.collapseAll();
    assert.deepEqual(names(model), ["Docs/", "src/", "z.md"]);
  });
});

describe("ExplorerService", () => {
  const setup = (root: string, answers: { trash?: boolean } = {}) => {
    const sent: Array<{ name: string; params: any }> = [];
    const trashed: string[] = [];
    const opened: string[] = [];
    const copied: string[] = [];
    const renamedTo: string[][] = [];
    const service = new ExplorerService({
      folders: () => [root],
      exclude: () => DEFAULT_EXPLORER_EXCLUDE,
      send: (name, params) => sent.push({ name, params }),
      confirmTrash: async () => answers.trash ?? true,
      trash: async (file) => {
        trashed.push(file);
        fs.rmSync(file, { recursive: true, force: true });
      },
      reveal: () => {},
      copy: (text) => copied.push(text),
      openFile: (file) => opened.push(file),
      renamed: (from, to) => renamedTo.push([from, to]),
      pauseEditorWatchers: async () => {},
      resumeEditorWatchers: () => {},
      openTerminal: () => {}
    });
    return { service, sent, trashed, opened, copied, renamedTo };
  };
  const errors = (sent: Array<{ name: string; params: any }>) => sent.filter((message) => message.name === "explorer.error").map((message) => message.params.message as string);

  it("lists only folders of the window", async () => {
    const root = temp();
    try {
      touch(root, "a.txt");
      const { service, sent } = setup(root);
      await service.list(1, root);
      await service.list(2, os.tmpdir());
      assert.deepEqual(sent[0].params.entries.map((entry: DirEntry) => entry.name), ["a.txt"]);
      assert.ok(sent[1].params.error);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("creates, renames and trashes, refusing bad names and paths outside the folder", async () => {
    const root = temp();
    try {
      const { service, sent, trashed, opened, copied, renamedTo } = setup(root);
      await service.create(root, "new.ts", "file");
      assert.ok(fs.existsSync(path.join(root, "new.ts")));
      assert.deepEqual(opened, [path.join(root, "new.ts")]);
      await service.create(root, "dir", "folder");
      assert.ok(fs.statSync(path.join(root, "dir")).isDirectory());
      await service.create(root, "new.ts", "file");
      await service.create(root, "a/b", "file");
      await service.create(os.tmpdir(), "escape.txt", "file");
      assert.equal(errors(sent).length, 3, errors(sent).join("|"));
      assert.ok(!fs.existsSync(path.join(os.tmpdir(), "escape.txt")));
      await service.rename(path.join(root, "new.ts"), "renamed.ts");
      assert.deepEqual(renamedTo, [[path.join(root, "new.ts"), path.join(root, "renamed.ts")]], "open editors are told");
      assert.ok(fs.existsSync(path.join(root, "renamed.ts")) && !fs.existsSync(path.join(root, "new.ts")));
      await service.rename(path.join(root, "renamed.ts"), "dir");
      assert.equal(errors(sent).length, 4);
      await service.rename(root, "nope");
      assert.equal(errors(sent).length, 5, "the folder itself can't be renamed");
      await service.remove(path.join(root, "renamed.ts"));
      assert.deepEqual(trashed, [path.join(root, "renamed.ts")]);
      await service.remove(root);
      assert.ok(fs.existsSync(root), "the folder itself can't be deleted");
      service.copyPath(path.join(root, "dir"), true);
      service.copyPath(path.join(root, "dir"), false);
      assert.deepEqual(copied, ["dir", path.join(root, "dir")]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not rename over another file that differs only in case (case-sensitive disks)", async () => {
    const root = temp();
    try {
      touch(root, "README");
      const insensitive = fs.existsSync(path.join(root, "readme"));
      if (!insensitive) {
        fs.writeFileSync(path.join(root, "readme"), "lower-case file");
      }
      const { service, sent } = setup(root);
      await service.rename(path.join(root, "readme"), "README");
      if (insensitive) {
        assert.equal(errors(sent).length, 0, "the same file under another case is a plain rename");
      } else {
        assert.equal(errors(sent).length, 1, "another file may not be replaced");
        assert.equal(fs.readFileSync(path.join(root, "readme"), "utf8"), "lower-case file");
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not stop a parent of watched folders from being renamed from outside", async () => {
    const root = temp();
    try {
      fs.mkdirSync(path.join(root, "src", "lib"), { recursive: true });
      const { service } = setup(root);
      service.watch([root, path.join(root, "src"), path.join(root, "src", "lib")]);
      fs.renameSync(path.join(root, "src"), path.join(root, "source"));
      assert.ok(fs.existsSync(path.join(root, "source", "lib")));
      service.dispose();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the file when the confirmation is declined", async () => {
    const root = temp();
    try {
      touch(root, "keep.txt");
      const { service, trashed } = setup(root, { trash: false });
      await service.remove(path.join(root, "keep.txt"));
      assert.deepEqual(trashed, []);
      assert.ok(fs.existsSync(path.join(root, "keep.txt")));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("tells the page when a watched directory changes, once for a burst, and stops when unwatched", async () => {
    const root = temp();
    const { service, sent } = setup(root);
    try {
      service.watch([root]);
      touch(root, "one.txt");
      touch(root, "two.txt");
      await new Promise((resolve) => setTimeout(resolve, 700));
      const changes = sent.filter((message) => message.name === "explorer.changed");
      assert.ok(changes.length >= 1 && changes.length <= 2, `${changes.length}`);
      assert.equal(changes[0].params.dir, root);
      service.watch([]);
      sent.length = 0;
      touch(root, "three.txt");
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(sent.length, 0);
    } finally {
      service.dispose();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
