// Argus Desktop folders: the recent list (folders now, workspace files later), the window title and folder label, and how
// opening a folder is decided. Pure parts only; test/desktop/folders.mjs runs the real app.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { baseName, decideOpen, folderLabel, openSetting, recentName, revealLabel, windowTitle } from "../desktop/shared/folders.ts";
import { addRecent, parseRecent, removeRecent } from "../desktop/shared/recentList.ts";
import { RecentFolders } from "../desktop/main/recentFolders.ts";

describe("recent list", () => {
  it("moves an entry to the front, lists it once and caps the list", () => {
    const list = [{ kind: "folder" as const, path: "/b" }, { kind: "folder" as const, path: "/a" }];
    assert.deepEqual(addRecent(list, { kind: "folder", path: "/a" }, "linux"), [{ kind: "folder", path: path.resolve("/a") }, { kind: "folder", path: "/b" }]);
    assert.equal(addRecent([{ kind: "folder", path: "/A" }], { kind: "folder", path: "/a" }, "win32").length, 1);
    assert.equal(addRecent([{ kind: "folder", path: "/A" }], { kind: "folder", path: "/a" }, "linux").length, 2);
    const many = Array.from({ length: 12 }, (_, i) => ({ kind: "folder" as const, path: "/f" + i }));
    assert.equal(addRecent(many, { kind: "folder", path: "/new" }, "linux").length, 10);
  });
  it("keeps a folder and a workspace file apart", () => {
    const list = addRecent([{ kind: "folder", path: "/x" }], { kind: "workspace", path: "/x" }, "linux");
    assert.deepEqual(list.map((entry) => entry.kind), ["workspace", "folder"]);
  });
  it("reads the first version's file (plain folder strings) and ignores junk", () => {
    assert.deepEqual(parseRecent(["/a", { kind: "workspace", path: "/w.code-workspace" }, 5, null, { kind: "x", path: "/q" }, { kind: "folder" }, ""]), [
      { kind: "folder", path: "/a" },
      { kind: "workspace", path: "/w.code-workspace" }
    ]);
    assert.deepEqual(parseRecent({ not: "a list" }), []);
  });
  it("removes one entry by file system rules", () => {
    const list = [{ kind: "folder" as const, path: "/a" }, { kind: "folder" as const, path: "/b" }];
    assert.deepEqual(removeRecent(list, "/a/", "linux"), [{ kind: "folder", path: "/b" }]);
    assert.equal(removeRecent(list, "/A", "win32").length, 1);
    assert.equal(removeRecent(list, "/A", "linux").length, 2);
  });
  it("stores, removes and clears through the file, and lists folders only from list()", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "argus-recent-"));
    const recent = new RecentFolders(path.join(dir, "r.json"));
    recent.add("/one");
    recent.add("/two.code-workspace", "workspace");
    assert.deepEqual(recent.entries().map((entry) => entry.kind), ["workspace", "folder"]);
    assert.deepEqual(recent.list(), [path.resolve("/one")]);
    recent.remove("/two.code-workspace");
    assert.equal(recent.entries().length, 1);
    recent.clear();
    assert.deepEqual(recent.entries(), []);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("names and titles", () => {
  it("names a folder in either path style", () => {
    assert.equal(baseName("C:\\work\\app"), "app");
    assert.equal(baseName("/home/me/app/"), "app");
    assert.equal(baseName("/"), "/");
    assert.equal(folderLabel(undefined), "No folder");
    assert.equal(folderLabel("/home/me/app"), "app");
  });
  it("titles a window like VS Code", () => {
    assert.equal(windowTitle("Argus Desktop", "/home/me/app"), "app - Argus Desktop");
    assert.equal(windowTitle("Argus Desktop", undefined), "Argus Desktop");
  });
  it("names a workspace file without its extension", () => {
    assert.equal(recentName({ kind: "workspace", path: "/p/team.code-workspace" }), "team");
    assert.equal(recentName({ kind: "folder", path: "/p/team.code-workspace" }), "team.code-workspace");
  });
  it("names the file manager per OS", () => {
    assert.equal(revealLabel("darwin"), "Reveal in Finder");
    assert.equal(revealLabel("win32"), "Reveal in File Explorer");
    assert.equal(revealLabel("linux"), "Reveal in File Manager");
  });
});

describe("opening a folder", () => {
  const base = { existing: false, fromHasFolder: true, explicitNew: false, setting: "ask" as const };
  it("focuses the window that already has the folder, whatever else is asked", () => {
    assert.equal(decideOpen({ ...base, existing: true, explicitNew: true }), "focus");
  });
  it("reuses a window with no folder without asking", () => {
    assert.equal(decideOpen({ ...base, fromHasFolder: false }), "current");
    assert.equal(decideOpen({ ...base, fromHasFolder: false, setting: "newWindow" }), "current");
  });
  it("asks, or follows the setting, when the window has a folder", () => {
    assert.equal(decideOpen(base), "ask");
    assert.equal(decideOpen({ ...base, setting: "currentWindow" }), "current");
    assert.equal(decideOpen({ ...base, setting: "newWindow" }), "new");
  });
  it("Ctrl/Cmd-click always opens a new window", () => {
    assert.equal(decideOpen({ ...base, explicitNew: true, setting: "currentWindow" }), "new");
    assert.equal(decideOpen({ ...base, fromHasFolder: false, explicitNew: true }), "new");
  });
  it("treats an unknown setting as ask", () => {
    assert.equal(openSetting("sometimes"), "ask");
    assert.equal(openSetting(undefined), "ask");
    assert.equal(openSetting("newWindow"), "newWindow");
  });
});
