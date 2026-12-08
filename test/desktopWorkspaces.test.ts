// Argus Desktop multi-folder workspaces: the .code-workspace format, the workspace key, the settings scopes of a window
// on a workspace file, the shim's workspace folders, and the board scope across several folders. Pure parts only;
// test/desktop/folders.mjs runs the real app.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { SettingsStore } from "../desktop/main/settingsStore.ts";
import { folderKey } from "../desktop/shared/argusUri.ts";
import { addRecent } from "../desktop/shared/recentList.ts";
import { recentName, windowTitleFor } from "../desktop/shared/folders.ts";
import { editWorkspaceFolders, editWorkspaceSetting, formatWorkspaceFile, isWorkspaceFile, parseWorkspaceFile, pathForFile, splitMissing, workspaceKey, workspaceName } from "../desktop/shared/workspaceFile.ts";
import { createConfiguration } from "../desktop/shim/config.ts";
import { createWorkspace } from "../desktop/shim/workspace.ts";
import { nullRuntime } from "../desktop/shim/runtime.ts";
import type { Runtime } from "../desktop/shim/runtime.ts";
import { Uri } from "../desktop/shim/types.ts";
import { normalize, sessionFilter } from "../src/services/sessionScopeFilter.ts";

const temp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "argus-ws-")));

describe(".code-workspace parsing", () => {
  const file = path.resolve("/projects/team/my.code-workspace");
  it("resolves relative paths against the file's folder and keeps absolute ones", () => {
    const abs = path.resolve("/elsewhere/lib");
    const parsed = parseWorkspaceFile(JSON.stringify({ folders: [{ path: "app" }, { path: "../sibling" }, { path: abs }, { path: "." }] }), file);
    assert.deepEqual(parsed?.folders.map((folder) => folder.path), [path.resolve("/projects/team/app"), path.resolve("/projects/sibling"), abs, path.resolve("/projects/team")]);
    assert.equal(parsed?.folders[0].raw, "app");
  });
  it("reads names, bare strings, file URIs, comments and trailing commas", () => {
    const text = `// the team workspace
{
  /* folders */
  "folders": [
    { "path": "app", "name": "Application", },
    "lib",
    { "uri": ${JSON.stringify(Uri.file(path.resolve("/data/uri-folder")).toString())} },
    { "name": "no path" },
    42,
  ],
  "settings": { "argus.sessions.scope": "all", },
}`;
    const parsed = parseWorkspaceFile(text, file);
    assert.deepEqual(
      parsed?.folders.map((folder) => [path.basename(folder.path), folder.name]),
      [["app", "Application"], ["lib", undefined], ["uri-folder", undefined]]
    );
    assert.deepEqual(parsed?.settings, { "argus.sessions.scope": "all" });
  });
  it("lists a folder once, whichever way it is written, and ignores a missing settings key", () => {
    const parsed = parseWorkspaceFile(JSON.stringify({ folders: [{ path: "a" }, { path: "./a/" }, { path: "A" }] }), file, "win32");
    assert.equal(parsed?.folders.length, 1);
    assert.deepEqual(parsed?.settings, {});
    assert.equal(parseWorkspaceFile(JSON.stringify({ folders: [{ path: "a" }, { path: "A" }] }), file, "linux")?.folders.length, 2);
  });
  it("refuses text that is not a JSON object", () => {
    assert.equal(parseWorkspaceFile("{ folders: [", file), undefined);
    assert.equal(parseWorkspaceFile("[1, 2]", file), undefined);
    assert.equal(parseWorkspaceFile("", file), undefined);
    assert.deepEqual(parseWorkspaceFile("{}", file)?.folders, []);
  });
  it("tells folders that exist from ones that do not", () => {
    const parsed = parseWorkspaceFile(JSON.stringify({ folders: [{ path: "here" }, { path: "gone" }] }), file)!;
    const { present, missing } = splitMissing(parsed.folders, (folder) => path.basename(folder) === "here");
    assert.deepEqual([present.length, missing.length], [1, 1]);
    assert.equal(path.basename(missing[0].path), "gone");
  });
  it("recognises the extension", () => {
    assert.ok(isWorkspaceFile("C:\\x\\team.code-workspace") && isWorkspaceFile("/x/TEAM.CODE-WORKSPACE"));
    assert.ok(!isWorkspaceFile("/x/team.json") && !isWorkspaceFile("/x/code-workspace"));
  });
});

describe(".code-workspace writing", () => {
  const file = path.resolve("/projects/team/my.code-workspace");
  it("writes folders inside the file's folder as relative paths and others as absolute with forward slashes", () => {
    assert.equal(pathForFile(file, path.resolve("/projects/team/app")), "app");
    assert.equal(pathForFile(file, path.resolve("/projects/team")), ".");
    const outside = pathForFile(file, path.resolve("/projects/other"));
    assert.ok(!outside.includes("\\") && !outside.startsWith(".."), outside);
    const text = formatWorkspaceFile(file, [{ path: path.resolve("/projects/team/app"), name: "App" }, { path: path.resolve("/projects/other") }]);
    const parsed = parseWorkspaceFile(text, file)!;
    assert.deepEqual(parsed.folders.map((folder) => [folder.path, folder.name]), [[path.resolve("/projects/team/app"), "App"], [path.resolve("/projects/other"), undefined]]);
  });
  it("changes only the folders list and keeps comments and settings", () => {
    const text = `// keep me\n{\n  "folders": [ { "path": "a" } ],\n  // settings below\n  "settings": { "x": 1 }\n}\n`;
    const next = editWorkspaceFolders(text, file, [{ path: path.resolve("/projects/team/a"), raw: "a" }, { path: path.resolve("/projects/team/b") }]);
    assert.ok(next.startsWith("// keep me"));
    assert.ok(next.includes("// settings below") && next.includes('"x": 1'));
    assert.deepEqual(parseWorkspaceFile(next, file)?.folders.map((folder) => path.basename(folder.path)), ["a", "b"]);
  });
  it("writes a sibling folder added to a saved file relative ('../web'), and not for an untitled flag-less entry", () => {
    const saved = path.resolve("/src/api/team.code-workspace");
    const next = editWorkspaceFolders(`{ "folders": [ { "path": "." } ] }`, saved, [{ path: path.resolve("/src/api"), raw: "." }, { path: path.resolve("/src/web"), raw: "", relative: true }]);
    assert.deepEqual(JSON.parse(next).folders.map((folder: { path: string }) => folder.path), [".", "../web"]);
    const absolute = editWorkspaceFolders("{}", saved, [{ path: path.resolve("/src/web"), raw: "" }]);
    assert.ok(!JSON.parse(absolute).folders[0].path.startsWith(".."));
  });
  it("keeps remote folders it cannot open when the folders list is rewritten", () => {
    const text = `{ "folders": [ { "uri": "vscode-remote://wsl+Ubuntu/home/u/api", "name": "api" }, { "path": "a" } ] }`;
    const next = editWorkspaceFolders(text, file, [{ path: path.resolve("/projects/team/a"), raw: "a" }, { path: path.resolve("/projects/team/b") }]);
    const folders = JSON.parse(next).folders;
    assert.equal(folders[0].uri, "vscode-remote://wsl+Ubuntu/home/u/api");
    assert.deepEqual(folders.slice(1).map((folder: { path: string }) => folder.path), ["a", "b"]);
  });
  it("copies a workspace to a new place keeping other keys, remote folders and comments, with paths made relative to it", () => {
    const text = `// team
{ "folders": [ { "path": "work" }, { "uri": "vscode-remote://wsl+Ubuntu/home/u/api", "name": "api (WSL)" } ], "settings": { "x": 1 }, "launch": { "version": "0.2.0" }, "extensions": { "recommendations": ["a.b"] } }`;
    const copy = path.resolve("/projects/team/sub/copy.code-workspace");
    const next = editWorkspaceFolders(text, copy, [{ path: path.resolve("/projects/team/sub/work") }]);
    assert.ok(next.startsWith("// team"));
    const json = JSON.parse(next.slice(next.indexOf("{")));
    assert.equal(json.folders.length, 2);
    assert.ok(json.folders.some((folder: { uri?: string }) => folder.uri === "vscode-remote://wsl+Ubuntu/home/u/api"));
    assert.equal(json.folders.find((folder: { path?: string }) => folder.path)?.path, "work");
    assert.deepEqual(json.launch, { version: "0.2.0" });
    assert.deepEqual(json.extensions, { recommendations: ["a.b"] });
    assert.deepEqual(json.settings, { x: 1 });
  });
  it("keeps folders outside the file's folder relative when the old path was relative or the workspace was untitled", () => {
    const copy = path.resolve("/projects/team/sub/copy.code-workspace");
    const kept = [{ path: path.resolve("/projects/work"), raw: "../work", relative: true }, { path: path.resolve("/projects/abs") }];
    const folders = JSON.parse(formatWorkspaceFile(copy, kept)).folders;
    assert.deepEqual(folders.map((folder: { path: string }) => folder.path), ["../../work", path.resolve("/projects/abs").split(path.sep).join("/")]);
    const same = JSON.parse(formatWorkspaceFile(path.resolve("/projects/team/x.code-workspace"), [{ path: path.resolve("/projects/work"), raw: "../work", relative: true }])).folders;
    assert.equal(same[0].path, "../work");
  });
  it("writes absolute entries relative when saving an untitled or one-folder workspace", () => {
    const file = path.resolve("/projects/team/mine.code-workspace");
    const entries = [{ path: path.resolve("/projects/team/work"), raw: path.resolve("/projects/team/work"), relative: true }, { path: path.resolve("/projects/team"), raw: path.resolve("/projects/team"), relative: true }, { path: path.resolve("/projects/other"), relative: true }];
    assert.deepEqual(JSON.parse(formatWorkspaceFile(file, entries)).folders.map((folder: { path: string }) => folder.path), ["work", ".", "../other"]);
    const above = path.resolve("/projects/team/sub/x.code-workspace");
    assert.deepEqual(JSON.parse(formatWorkspaceFile(above, entries)).folders.map((folder: { path: string }) => folder.path), ["../work", "..", "../../other"]);
  });
  it("sets and removes one key of settings, creating the object when needed", () => {
    const withKey = editWorkspaceSetting(`{\n  // c\n  "folders": []\n}\n`, "argus.sessions.scope", "all");
    assert.ok(withKey.includes("// c"));
    assert.deepEqual(parseWorkspaceFile(withKey, file)?.settings, { "argus.sessions.scope": "all" });
    assert.deepEqual(parseWorkspaceFile(editWorkspaceSetting(withKey, "argus.sessions.scope", undefined), file)?.settings, {});
    assert.deepEqual(parseWorkspaceFile(editWorkspaceSetting("", "a.b", 1), file)?.settings, { "a.b": 1 });
  });
});

describe("workspace key and names", () => {
  it("is the file path, folded to lower case on Windows and macOS only", () => {
    assert.equal(workspaceKey("/W/My.code-workspace", "win32"), workspaceKey("/w/my.code-workspace", "win32"));
    assert.equal(workspaceKey("/W/My.code-workspace", "darwin"), workspaceKey("/w/my.code-workspace", "darwin"));
    assert.notEqual(workspaceKey("/W/My.code-workspace", "linux"), workspaceKey("/w/my.code-workspace", "linux"));
    assert.equal(workspaceKey("/w/x.code-workspace/", "linux"), workspaceKey("/w/x.code-workspace", "linux"));
    assert.match(workspaceKey("/w/x.code-workspace"), /^[0-9a-f]{16}$/);
    assert.equal(workspaceKey(undefined), workspaceKey(undefined));
  });
  it("names a workspace like VS Code does", () => {
    assert.equal(workspaceName("/x/team.code-workspace", false), "team (Workspace)");
    assert.equal(workspaceName("/x/anything.code-workspace", true), "Untitled (Workspace)");
    assert.equal(windowTitleFor("Argus Desktop", workspaceName("/x/team.code-workspace", false)), "team (Workspace) - Argus Desktop");
    assert.equal(windowTitleFor("Argus Desktop", undefined), "Argus Desktop");
  });
  it("lists a workspace file in the recent list next to folders, newest first, under its own name", () => {
    let list = addRecent([], { kind: "folder", path: "/a" }, "linux");
    list = addRecent(list, { kind: "workspace", path: "/w/team.code-workspace" }, "linux");
    assert.deepEqual(list.map((entry) => entry.kind), ["workspace", "folder"]);
    assert.equal(recentName(list[0]), "team");
  });
});

describe("settings of a window on a workspace file", () => {
  const setup = () => {
    const dir = temp();
    const one = path.join(dir, "one");
    const two = path.join(dir, "two");
    fs.mkdirSync(path.join(one, ".vscode"), { recursive: true });
    fs.mkdirSync(two, { recursive: true });
    fs.writeFileSync(path.join(one, ".vscode", "settings.json"), `{ "argus.sessions.scope": "folder", "editor.tabSize": 2 }`);
    const code = path.join(dir, "team.code-workspace");
    fs.writeFileSync(code, `// team\n{ "folders": [{ "path": "one" }, { "path": "two" }], "settings": { "argus.usage.enabled": false, "editor.fontSize": 14 } }\n`);
    const userFile = path.join(dir, "settings.json");
    fs.writeFileSync(userFile, `{ "argus.usage.enabled": true }`);
    return { dir, one, two, code, userFile };
  };
  it("reads the workspace scope from the file's settings key and each folder from its own file", () => {
    const { dir, one, two, code, userFile } = setup();
    const store = new SettingsStore(userFile, undefined, code, [one, two]);
    assert.deepEqual(store.read(), { user: { "argus.usage.enabled": true }, workspace: { "argus.usage.enabled": false }, folders: { [one]: { "argus.sessions.scope": "folder" }, [two]: {} } });
    assert.equal(store.workspaceFile, code);
    assert.deepEqual(store.folderFiles, [path.join(one, ".vscode", "settings.json"), path.join(two, ".vscode", "settings.json")]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("writes the workspace scope into the file (comments and other keys stay) and a folder's into its own file", () => {
    const { dir, one, two, code, userFile } = setup();
    const store = new SettingsStore(userFile, undefined, code, [one, two]);
    store.update("workspace", "argus.sessions.scope", "all");
    const text = fs.readFileSync(code, "utf8");
    assert.ok(text.startsWith("// team") && text.includes('"editor.fontSize": 14'));
    assert.equal(store.read().workspace["argus.sessions.scope"], "all");
    assert.ok(!fs.existsSync(path.join(one, ".vscode", "settings.json.tmp")));
    store.update("folder", "argus.sessions.scope", "window", two);
    assert.equal(JSON.parse(fs.readFileSync(path.join(two, ".vscode", "settings.json"), "utf8"))["argus.sessions.scope"], "window");
    assert.equal(JSON.parse(fs.readFileSync(path.join(one, ".vscode", "settings.json"), "utf8"))["argus.sessions.scope"], "folder");
    assert.throws(() => store.update("folder", "argus.x", 1, path.join(dir, "elsewhere")), /not part of this window/);
    store.update("user", "argus.usage.enabled", undefined);
    assert.deepEqual(store.read().user, {});
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("keeps the last good settings when the workspace file cannot be parsed", () => {
    const { dir, one, two, code, userFile } = setup();
    const store = new SettingsStore(userFile, undefined, code, [one, two]);
    fs.writeFileSync(code, "{ not json");
    assert.equal(store.readIfValid(), undefined);
    assert.throws(() => store.update("workspace", "argus.x", 1), /could not be read/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("behaves as before for one folder, and moves between a folder and a workspace", () => {
    const { dir, one, two, code, userFile } = setup();
    const store = new SettingsStore(userFile, one);
    assert.equal(store.workspaceFile, path.join(one, ".vscode", "settings.json"));
    assert.deepEqual(store.read().folders, undefined);
    assert.deepEqual(store.read().workspace, { "argus.sessions.scope": "folder" });
    store.setWorkspace(code, [one, two]);
    assert.equal(store.workspaceFile, code);
    assert.deepEqual(store.read().workspace, { "argus.usage.enabled": false });
    store.setWorkspace(undefined, [one]);
    assert.equal(store.workspaceFile, path.join(one, ".vscode", "settings.json"));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("configuration with folder settings", () => {
  const folderA = path.resolve("/ws/a");
  const folderB = path.resolve("/ws/b");
  const make = () => {
    const calls: Array<{ method: string; params: any }> = [];
    const runtime: Runtime = { ...nullRuntime, call: async (method, params) => (calls.push({ method, params }), undefined as any) };
    const config = createConfiguration(runtime, { "argus.x": "default" }, { user: { "argus.x": "user" }, workspace: { "argus.x": "workspace" }, folders: { [folderA]: { "argus.x": "a" }, [folderB]: {} } }, () => true);
    return { config, calls };
  };
  it("layers the folder's own settings on top only when a folder scope is given", () => {
    const { config } = make();
    assert.equal(config.getConfiguration("argus").get("x"), "workspace");
    assert.equal(config.getConfiguration("argus", Uri.file(path.join(folderA, "src", "f.ts"))).get("x"), "a");
    assert.equal(config.getConfiguration("argus", { uri: Uri.file(folderA) }).get("x"), "a");
    assert.equal(config.getConfiguration("argus", Uri.file(path.join(folderB, "f.ts"))).get("x"), "workspace");
    assert.equal(config.getConfiguration("argus", Uri.file(path.resolve("/ws/other/f.ts"))).get("x"), "workspace");
    const inspected = config.getConfiguration("argus", Uri.file(folderA)).inspect<string>("x");
    assert.deepEqual([inspected?.globalValue, inspected?.workspaceValue, inspected?.workspaceFolderValue], ["user", "workspace", "a"]);
  });
  it("writes a WorkspaceFolder-target update to that folder's own file", async () => {
    const { config, calls } = make();
    await config.getConfiguration("argus", Uri.file(folderB)).update("x", "b", 3);
    assert.deepEqual(calls.at(-1)?.params, { scope: "folder", key: "argus.x", value: "b", folder: folderB });
    assert.equal(config.getConfiguration("argus", Uri.file(folderB)).get("x"), "b");
    assert.equal(config.getConfiguration("argus").get("x"), "workspace");
    await config.getConfiguration("argus").update("x", "w", 2);
    assert.equal(calls.at(-1)?.params.scope, "workspace");
  });
  it("reports a change made to one folder's file", () => {
    const { config } = make();
    const seen: boolean[] = [];
    config.onDidChangeConfiguration((event) => seen.push(event.affectsConfiguration("argus.x")));
    config.applyRemote({ user: { "argus.x": "user" }, workspace: { "argus.x": "workspace" }, folders: { [folderA]: { "argus.x": "a2" }, [folderB]: {} } });
    assert.deepEqual(seen, [true]);
    assert.equal(config.getConfiguration("argus", Uri.file(folderA)).get("x"), "a2");
  });
});

describe("the shim's workspace folders", () => {
  const init = (folders: string[], names?: string[], workspaceFile?: string) => ({
    folders,
    folderNames: names,
    workspaceFile,
    workspaceName: workspaceFile ? "team (Workspace)" : undefined,
    packageJSON: {},
    settings: { user: {}, workspace: {} }
  });
  it("lists every folder in order with index and name, and names the workspace", () => {
    const a = path.resolve("/ws/a");
    const b = path.resolve("/ws/b");
    const handle = createWorkspace(nullRuntime, init([a, b], ["", "Backend"], path.resolve("/ws/team.code-workspace")));
    const folders = handle.workspace.workspaceFolders as Array<{ name: string; index: number; uri: { fsPath: string } }>;
    assert.deepEqual(folders.map((folder) => [folder.index, folder.name, folder.uri.fsPath]), [[0, "a", Uri.file(a).fsPath], [1, "Backend", Uri.file(b).fsPath]]);
    assert.equal(handle.workspace.name, "team (Workspace)");
    assert.equal((handle.workspace.workspaceFile as { fsPath: string }).fsPath, Uri.file(path.resolve("/ws/team.code-workspace")).fsPath);
    assert.equal(handle.workspace.rootPath, Uri.file(a).fsPath);
    handle.dispose();
  });
  it("names a single folder window after the folder and has no workspace file", () => {
    const handle = createWorkspace(nullRuntime, init([path.resolve("/ws/a")]));
    assert.equal(handle.workspace.name, "a");
    assert.equal(handle.workspace.workspaceFile, undefined);
    handle.dispose();
  });
  it("fires onDidChangeWorkspaceFolders with what was added and removed, and not for a rename", () => {
    const a = path.resolve("/ws/a");
    const b = path.resolve("/ws/b");
    const c = path.resolve("/ws/c");
    const handle = createWorkspace(nullRuntime, init([a]));
    const events: Array<{ added: string[]; removed: string[] }> = [];
    (handle.workspace.onDidChangeWorkspaceFolders as (listener: (event: { added: Array<{ name: string }>; removed: Array<{ name: string }> }) => void) => unknown)((event) =>
      events.push({ added: event.added.map((folder) => folder.name), removed: event.removed.map((folder) => folder.name) })
    );
    handle.applyFolders({ folders: [a, b], workspaceFile: path.resolve("/u/untitled.code-workspace"), workspaceName: "Untitled (Workspace)" });
    handle.applyFolders({ folders: [b, c] });
    handle.applyFolders({ folders: [b, c], folderNames: ["B", "C"] });
    assert.deepEqual(events, [{ added: ["b"], removed: [] }, { added: ["c"], removed: ["a"] }]);
    assert.deepEqual((handle.workspace.workspaceFolders as Array<{ name: string; index: number }>).map((folder) => [folder.name, folder.index]), [["B", 0], ["C", 1]]);
    assert.equal(handle.workspace.workspaceFile, undefined);
    handle.dispose();
  });
  it("finds files in every folder, and gives relative paths with the folder name when there are several", async () => {
    const dir = temp();
    const a = path.join(dir, "a");
    const b = path.join(dir, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(a, "one.txt"), "1");
    fs.writeFileSync(path.join(b, "two.txt"), "2");
    const handle = createWorkspace(nullRuntime, init([a, b]));
    const find = handle.workspace.findFiles as (include: string) => Promise<Array<{ fsPath: string }>>;
    const found = (await find("**/*.txt")).map((uri) => path.basename(uri.fsPath)).sort();
    assert.deepEqual(found, ["one.txt", "two.txt"]);
    const relative = handle.workspace.asRelativePath as (file: string, include?: boolean) => string;
    assert.equal(relative(path.join(b, "two.txt")), "b/two.txt");
    assert.equal(relative(path.join(b, "two.txt"), false), "two.txt");
    handle.applyFolders({ folders: [a] });
    assert.equal(relative(path.join(a, "one.txt")), "one.txt");
    handle.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("the board scope across the folders of a workspace", () => {
  // The same rule serves VS Code's multi-root workspaces: a session belongs when it is inside ANY folder.
  it("includes a session from each folder and leaves out the rest", () => {
    const a = path.resolve("/ws/a");
    const b = path.resolve("/ws/b");
    const norepo = () => undefined;
    for (const scope of ["window", "folder"] as const) {
      const filter = sessionFilter([a, b], scope, norepo);
      assert.equal(filter({ cwd: path.join(a, "src") }), true, scope);
      assert.equal(filter({ cwd: b }), true, scope);
      assert.equal(filter({ cwd: path.resolve("/ws/c") }), false, scope);
      assert.equal(filter({ cwd: path.resolve("/ws/c"), worktrees: [path.join(b, "wt")] }), true, scope);
    }
    assert.equal(folderKey(a) === normalize(a), true);
  });
});
