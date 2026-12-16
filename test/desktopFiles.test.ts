// Argus Desktop Go to File (Ctrl/Cmd+P): the fuzzy matcher and ranking, "file:line", the file list builder (git and a
// plain walk, excludes, the cap), its cache, and the recent files list. test/desktop/files.mjs runs the real app.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { baseOf, dirOf, fuzzyMatch, matchFile, parseFileQuery, rankFiles } from "../desktop/shared/fuzzy.ts";
import type { FileEntry } from "../desktop/shared/fuzzy.ts";
import { addRecentFile, parseRecentFiles } from "../desktop/shared/recentList.ts";
import { buildFileList, FileIndex } from "../desktop/main/fileIndex.ts";

const entry = (file: string, folder = 0): FileEntry => ({ folder, path: file });
const names = (query: string, files: string[], recent?: (entry: FileEntry) => number | undefined) => rankFiles(query, files.map((file) => entry(file)), { limit: 20, recent }).map((hit) => hit.entry.path);
const text = (value: string, ranges: Array<[number, number]>) => ranges.map(([a, b]) => value.slice(a, b)).join("|");

describe("fuzzyMatch", () => {
  it("needs the letters in order, ignoring case and spaces", () => {
    assert.ok(fuzzyMatch("quickopen", "quickOpen.tsx"));
    assert.ok(fuzzyMatch("qo", "quickOpen.tsx"));
    assert.ok(fuzzyMatch("q o", "quickOpen.tsx"));
    assert.equal(fuzzyMatch("oq", "quickOpen.tsx"), undefined);
    assert.equal(fuzzyMatch("xyz", "quickOpen.tsx"), undefined);
    assert.equal(fuzzyMatch("aaa", "aa"), undefined);
  });
  it("highlights the letters it chose, joined where they touch", () => {
    assert.equal(text("quickOpen.tsx", fuzzyMatch("quick", "quickOpen.tsx")!.ranges), "quick");
    // Initial letters of words win over scattered ones.
    assert.equal(text("quickOpen.tsx", fuzzyMatch("qo", "quickOpen.tsx")!.ranges), "q|O");
    assert.equal(text("src/shell/main.tsx", fuzzyMatch("ssm", "src/shell/main.tsx")!.ranges), "s|s|m");
  });
  it("scores a contiguous or word-start match above a scattered one", () => {
    const contiguous = fuzzyMatch("main", "main.tsx")!.score;
    const scattered = fuzzyMatch("main", "marketingainfo.ts")!.score;
    assert.ok(contiguous > scattered);
    assert.ok(fuzzyMatch("fb", "fooBar.ts")!.score > fuzzyMatch("fb", "afbc.ts")!.score);
  });
});

describe("ranking files", () => {
  it("puts an exact name first, then a prefix, then a contiguous run, then letters spread over the name, then the path", () => {
    const files = ["src/a/xmainx.ts", "src/main.ts", "lib/main/readme.md", "src/m_a_i_n.ts", "docs/main.tsx", "main"];
    assert.deepEqual(names("main", files), ["main", "src/main.ts", "docs/main.tsx", "src/a/xmainx.ts", "src/m_a_i_n.ts", "lib/main/readme.md"]);
  });
  it("matches a query with a slash against the whole path", () => {
    const files = ["src/shell/main.tsx", "src/main/index.ts", "test/shell.ts"];
    assert.deepEqual(names("shell/main", files), ["src/shell/main.tsx"]);
    const hit = matchFile("shell/main", entry("src/shell/main.tsx"))!;
    assert.equal(text("main.tsx", hit.nameRanges), "main");
    assert.equal(text("src/shell", hit.dirRanges), "shell");
  });
  it("matches the folder part when the name does not match", () => {
    assert.deepEqual(names("shellmain", ["src/shell/main.tsx", "src/other/main.tsx"]), ["src/shell/main.tsx"]);
  });
  it("breaks ties with recently opened files, then shorter and alphabetical paths", () => {
    const files = ["b/index.ts", "a/index.ts", "a/deeper/index.ts"];
    assert.deepEqual(names("index", files), ["a/index.ts", "b/index.ts", "a/deeper/index.ts"]);
    assert.deepEqual(names("index", files, (e) => (e.path === "b/index.ts" ? 0 : undefined))[0], "b/index.ts");
  });
  it("lists everything in the given order when the query is empty, recent first", () => {
    const files = ["a.ts", "b.ts", "c.ts"];
    assert.deepEqual(names("", files, (e) => (e.path === "c.ts" ? 0 : undefined)), ["c.ts", "a.ts", "b.ts"]);
  });
  it("keeps at most the limit", () => {
    const files = Array.from({ length: 50 }, (_, i) => `f${i}.ts`);
    assert.equal(rankFiles("f", files.map((file) => entry(file)), { limit: 5 }).length, 5);
  });
  it("a longer query ranks the same from the files the shorter one matched", () => {
    const all = ["src/service.ts", "src/store.ts", "lib/other.ts", "README.md", "src/shell/main.tsx"].map((file) => entry(file));
    let matched: FileEntry[] = [];
    rankFiles("s", all, { limit: 20, matched: (found) => (matched = found) });
    assert.ok(matched.length < all.length && matched.length > 0);
    const direct = rankFiles("ser", all, { limit: 20 }).map((hit) => hit.entry.path);
    assert.deepEqual(rankFiles("ser", matched, { limit: 20 }).map((hit) => hit.entry.path), direct);
  });
  it("splits a path", () => {
    assert.equal(baseOf("a/b/c.ts"), "c.ts");
    assert.equal(dirOf("a/b/c.ts"), "a/b");
    assert.equal(dirOf("c.ts"), "");
  });
});

describe("parseFileQuery", () => {
  it("reads file:line, file:line:column, #line and (line)", () => {
    assert.deepEqual(parseFileQuery("foo.ts:42"), { query: "foo.ts", line: 42, column: undefined });
    assert.deepEqual(parseFileQuery("foo.ts:42:7"), { query: "foo.ts", line: 42, column: 7 });
    assert.deepEqual(parseFileQuery("foo.ts#42"), { query: "foo.ts", line: 42, column: undefined });
    assert.deepEqual(parseFileQuery("foo.ts(42,3)"), { query: "foo.ts", line: 42, column: 3 });
    assert.deepEqual(parseFileQuery("  src/foo.ts:9  "), { query: "src/foo.ts", line: 9, column: undefined });
  });
  it("leaves anything else as the query", () => {
    assert.deepEqual(parseFileQuery("foo.ts"), { query: "foo.ts" });
    assert.deepEqual(parseFileQuery("foo.ts:"), { query: "foo.ts:" });
    assert.deepEqual(parseFileQuery(":42"), { query: ":42" });
    assert.deepEqual(parseFileQuery("foo.ts:0"), { query: "foo.ts:0" });
    assert.deepEqual(parseFileQuery(""), { query: "" });
  });
});

function tree(root: string, files: string[]): void {
  for (const file of files) {
    const full = path.join(root, ...file.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "x\n");
  }
}

describe("file list", () => {
  const temp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "argus-files-")));
  const haveGit = spawnSync("git", ["--version"]).status === 0;
  const nonGit = "this-git-does-not-exist";

  it("walks a folder that is not a repository, skipping node_modules, .git and caches", async () => {
    const root = temp();
    try {
      tree(root, ["a.ts", "src/b.ts", "src/deep/c.ts", "node_modules/x/index.js", ".git/config", "__pycache__/m.pyc", "src/node_modules/y.js", ".github/ci.yml", ".DS_Store"]);
      const list = await buildFileList([root], { git: nonGit });
      assert.deepEqual(list.files[0].slice().sort(), [".github/ci.yml", "a.ts", "src/b.ts", "src/deep/c.ts"]);
      assert.equal(list.capped, false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses git's list in a repository: tracked and untracked files, not ignored ones", { skip: !haveGit }, async () => {
    const root = temp();
    try {
      tree(root, ["tracked.ts", "src/also.ts", "ignored.log", "build/out.js", "new.ts"]);
      fs.writeFileSync(path.join(root, ".gitignore"), "*.log\nbuild/\n");
      const git = (...args: string[]) => assert.equal(spawnSync("git", ["-C", root, "-c", "user.email=a@b.c", "-c", "user.name=t", ...args]).status, 0);
      git("init", "-q");
      git("add", "tracked.ts", "src/also.ts", ".gitignore");
      git("commit", "-q", "-m", "x");
      const list = await buildFileList([root]);
      assert.deepEqual(list.files[0].slice().sort(), [".gitignore", "new.ts", "src/also.ts", "tracked.ts"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("lists each folder of a workspace and stops at the cap, saying so", async () => {
    const one = temp();
    const two = temp();
    try {
      tree(one, ["a.ts", "b.ts", "c.ts"]);
      tree(two, ["d.ts", "e.ts"]);
      const all = await buildFileList([one, two], { git: nonGit });
      assert.deepEqual(all.files.map((files) => files.length), [3, 2]);
      assert.equal(all.capped, false);
      // Exactly full is not capped.
      assert.equal((await buildFileList([one, two], { git: nonGit, cap: 5 })).capped, false);
      const capped = await buildFileList([one, two], { git: nonGit, cap: 4 });
      assert.deepEqual(capped.files.map((files) => files.length), [3, 1]);
      assert.equal(capped.capped, true);
      const first = await buildFileList([one, two], { git: nonGit, cap: 2 });
      assert.deepEqual(first.files.map((files) => files.length), [2, 0]);
      assert.equal(first.capped, true);
    } finally {
      fs.rmSync(one, { recursive: true, force: true });
      fs.rmSync(two, { recursive: true, force: true });
    }
  });

  it("caches the list: answers at once, rebuilds when stale, and follows the folders", async () => {
    const one = temp();
    const two = temp();
    try {
      tree(one, ["a.ts"]);
      tree(two, ["z.ts"]);
      let folders = [one];
      let clock = 1000;
      const index = new FileIndex(() => folders, { git: nonGit, freshMs: 500, now: () => clock });
      assert.equal(index.cached(), undefined);
      assert.deepEqual((await index.refresh()).files, [["a.ts"]]);
      assert.deepEqual(index.cached()?.files, [["a.ts"]]);
      // A file appears: a refresh within the fresh window keeps the old list, a later one sees it.
      tree(one, ["b.ts"]);
      assert.deepEqual((await index.refresh()).files, [["a.ts"]]);
      clock += 600;
      assert.deepEqual((await index.refresh()).files[0].slice().sort(), ["a.ts", "b.ts"]);
      // invalidate() makes the next refresh rebuild at once.
      tree(one, ["c.ts"]);
      index.invalidate();
      assert.equal((await index.refresh()).files[0].length, 3);
      // Other folders: the old cache is not offered for them.
      folders = [one, two];
      assert.equal(index.cached(), undefined);
      assert.deepEqual((await index.refresh()).folders, [one, two]);
    } finally {
      fs.rmSync(one, { recursive: true, force: true });
      fs.rmSync(two, { recursive: true, force: true });
    }
  });
});

describe("recent files", () => {
  it("moves a file to the front, once, and keeps the newest forty", () => {
    const a = path.resolve("/x/a.ts");
    const b = path.resolve("/x/b.ts");
    assert.deepEqual(addRecentFile([a, b], b, "linux"), [b, a]);
    assert.equal(addRecentFile([path.resolve("/X/A.ts")], a, "win32").length, 1);
    assert.equal(addRecentFile([path.resolve("/X/A.ts")], a, "linux").length, 2);
    const many = Array.from({ length: 45 }, (_, i) => path.resolve(`/x/f${i}.ts`));
    assert.equal(addRecentFile(many, a, "linux").length, 40);
  });
  it("ignores junk when reading", () => {
    assert.deepEqual(parseRecentFiles([path.resolve("/x/a.ts"), 3, "relative.ts", null]), [path.resolve("/x/a.ts")]);
    assert.deepEqual(parseRecentFiles("nope"), []);
  });
});
