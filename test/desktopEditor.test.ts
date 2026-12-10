// Editor pieces that need no Electron: the TextDocument maths, change events, findFiles (git and walk), dialog
// option mapping, atomic writes, the editor tabs in the saved layout, and the editor shim against a fake window page.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { mapFilters, openDialogOptions, saveDialogOptions } from "../desktop/shared/dialogs.ts";
import { parseLayout } from "../desktop/shared/layout.ts";
import { languageIdFor } from "../desktop/shared/languages.ts";
import { writeFileAtomic } from "../desktop/main/atomicWrite.ts";
import { createEditors } from "../desktop/shim/editors.ts";
import { findFilePaths } from "../desktop/shim/findFiles.ts";
import type { Runtime } from "../desktop/shim/runtime.ts";
import { createTabs } from "../desktop/shim/tabs.ts";
import { TextDocumentImpl } from "../desktop/shim/textDocument.ts";
import { Position, Range, RelativePattern, TabInputText, Uri } from "../desktop/shim/types.ts";

const temp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "argus-editor-test-")));
const doc = (text: string, name = "/x/a.txt") => new TextDocumentImpl(Uri.file(name), text);
const remove = (dir: string) => fs.rmSync(dir, { recursive: true, force: true });

describe("TextDocument", () => {
  it("answers lines, positions and offsets for LF text", () => {
    const d = doc("ab\ncde\n\nf");
    assert.equal(d.lineCount, 4);
    assert.equal(d.lineAt(1).text, "cde");
    assert.equal(d.lineAt(2).isEmptyOrWhitespace, true);
    assert.deepEqual(d.lineAt(1).range, new Range(1, 0, 1, 3));
    assert.equal(d.lineAt(1).rangeIncludingLineBreak.end.line, 2);
    assert.equal(d.offsetAt(new Position(1, 2)), 5);
    assert.deepEqual(d.positionAt(5), new Position(1, 2));
    assert.deepEqual(d.positionAt(3), new Position(1, 0));
    assert.deepEqual(d.positionAt(999), new Position(3, 1));
    assert.deepEqual(d.positionAt(-4), new Position(0, 0));
    assert.equal(d.getText(new Range(0, 1, 1, 2)), "b\ncd");
    assert.deepEqual(d.validatePosition(new Position(9, 9)), new Position(3, 1));
    assert.deepEqual(d.validatePosition(new Position(0, 99)), new Position(0, 2));
    assert.throws(() => d.lineAt(4));
  });

  it("counts a CRLF break as two characters and writes the file's own line ending", () => {
    const d = doc("ab\r\ncde\r\nf");
    assert.equal(d.eol, 2);
    assert.equal(d.lineCount, 3);
    assert.equal(d.getText(), "ab\r\ncde\r\nf");
    assert.equal(d.offsetAt(new Position(1, 0)), 4);
    assert.equal(d.offsetAt(new Position(2, 1)), 10);
    assert.deepEqual(d.positionAt(4), new Position(1, 0));
    // Between the \r and the \n: the end of the line.
    assert.deepEqual(d.positionAt(3), new Position(0, 2));
    assert.equal(d.getText(new Range(0, 1, 1, 1)), "b\r\nc");
    assert.equal(d.lfText(), "ab\ncde\nf");
    assert.equal(d.fileText(), "ab\r\ncde\r\nf");
  });

  it("picks the line ending most lines use, and drops a BOM from the text but writes it back", () => {
    assert.equal(doc("a\nb\r\nc\n").eol, 1);
    assert.equal(doc("a\r\nb\r\nc\n").eol, 2);
    const d = doc("\uFEFFhi\n");
    assert.equal(d.getText(), "hi\n");
    assert.equal(d.fileText(), "\uFEFFhi\n");
  });

  it("applies edits, reporting changes last-first with offsets from before the change", () => {
    const d = doc("one two three");
    const changes = d.applyEdits([
      { from: { line: 0, character: 0 }, to: { line: 0, character: 3 }, text: "1" },
      { from: { line: 0, character: 8 }, to: { line: 0, character: 13 }, text: "3\n3" }
    ]);
    assert.equal(d.getText(), "1 two 3\n3");
    assert.equal(d.version, 2);
    assert.equal(changes.length, 2);
    assert.deepEqual(changes.map((c) => [c.rangeOffset, c.rangeLength, c.text]), [[8, 5, "3\n3"], [0, 3, "1"]]);
    assert.deepEqual(changes[0].range, new Range(0, 8, 0, 13));
  });

  it("reports change text with the document's line ending and offsets over CRLF", () => {
    const d = doc("a\r\nb\r\nc");
    const [change] = d.applyEdits([{ from: { line: 1, character: 1 }, to: { line: 2, character: 0 }, text: "x\ny" }]);
    assert.equal(d.getText(), "a\r\nbx\r\nyc");
    assert.equal(change.rangeOffset, 4);
    assert.equal(change.rangeLength, 2);
    assert.equal(change.text, "x\r\ny");
  });

  it("keeps the version when nothing changed and tracks dirty against the saved version", () => {
    const d = doc("x");
    assert.equal(d.isDirty, false);
    d.applyEdits([]);
    assert.equal(d.version, 1);
    d.applyEdits([{ from: { line: 0, character: 1 }, to: { line: 0, character: 1 }, text: "y" }]);
    assert.equal(d.isDirty, true);
    d.savedVersion = d.version;
    assert.equal(d.isDirty, false);
  });

  it("replaces everything on a reload, as one change, and ignores an identical file", () => {
    const d = doc("old\ntext");
    assert.equal(d.replaceAll("old\ntext"), undefined);
    const change = d.replaceAll("new\r\nfile\r\n");
    assert.equal(d.getText(), "new\r\nfile\r\n");
    assert.equal(d.version, 2);
    assert.deepEqual(change?.range, new Range(0, 0, 1, 4));
    assert.equal(change?.rangeLength, 8);
  });

  it("finds the word at a position", () => {
    const d = doc("foo-bar baz.qux");
    assert.deepEqual(d.getWordRangeAtPosition(new Position(0, 9)), new Range(0, 8, 0, 11));
    assert.deepEqual(d.getWordRangeAtPosition(new Position(0, 7)), new Range(0, 4, 0, 7), "a position at the end of a word is in it");
    assert.equal(doc("a  b").getWordRangeAtPosition(new Position(0, 2)), undefined);
    assert.deepEqual(d.getWordRangeAtPosition(new Position(0, 1), /[a-z]+/), new Range(0, 0, 0, 3));
  });

  it("names the language from the file name", () => {
    assert.equal(languageIdFor("/a/README.md"), "markdown");
    assert.equal(languageIdFor("C:\\x\\package.json"), "json");
    assert.equal(languageIdFor("x/tsconfig.json"), "jsonc");
    assert.equal(languageIdFor("a.TSX"), "typescriptreact");
    assert.equal(languageIdFor("run.sh"), "shellscript");
    assert.equal(languageIdFor("a.yml"), "yaml");
    assert.equal(languageIdFor("a.py"), "python");
    assert.equal(languageIdFor("notes"), "plaintext");
  });
});

let gitAvailable = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  gitAvailable = false;
}

function writeTree(root: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
}
const rel = (root: string, found: string[]) => found.map((file) => path.relative(root, file).split(path.sep).join("/")).sort();
const NO_GIT = { git: "git-that-does-not-exist" };

describe("findFiles", () => {
  const tree = { "a.ts": "", "src/b.ts": "", "src/deep/c.ts": "", "src/d.md": "", "node_modules/x/index.ts": "", ".hidden/e.ts": "", "dist/out.ts": "" };

  it("lists a git repository with ls-files: tracked and untracked files, not ignored or deleted ones", { skip: !gitAvailable }, async () => {
    const root = temp();
    writeTree(root, { ...tree, ".gitignore": "dist/\nnode_modules/\n", "src/gone.ts": "" });
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "a.ts", "src/b.ts", ".gitignore", "src/gone.ts"], { cwd: root });
    fs.rmSync(path.join(root, "src", "gone.ts"));
    const sources: string[] = [];
    const found = await findFilePaths({ folders: [root], include: "**/*.ts", onSource: (_root, source) => sources.push(source) });
    assert.deepEqual(sources, ["git"]);
    // src/deep/c.ts and .hidden/e.ts are untracked but listed; dist and node_modules are ignored; the deleted file is gone.
    assert.deepEqual(rel(root, found), [".hidden/e.ts", "a.ts", "src/b.ts", "src/deep/c.ts"]);
    remove(root);
  });

  it("looks inside a committed submodule (gitlink) and an untracked nested repository", { skip: !gitAvailable }, async () => {
    const root = temp();
    const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" });
    writeTree(root, { "top.ts": "", "sub/Inner.ts": "", "nested/Deep.ts": "" });
    gitIn(path.join(root, "sub"), "init", "-q");
    gitIn(path.join(root, "sub"), "add", ".");
    gitIn(path.join(root, "sub"), "commit", "-q", "-m", "x");
    const sha = String(gitIn(path.join(root, "sub"), "rev-parse", "HEAD")).trim();
    gitIn(path.join(root, "nested"), "init", "-q");
    gitIn(root, "init", "-q");
    gitIn(root, "add", "top.ts");
    gitIn(root, "update-index", "--add", "--cacheinfo", `160000,${sha},sub`);
    const found = rel(root, await findFilePaths({ folders: [root], include: "**/*.ts" }));
    assert.deepEqual(found, ["nested/Deep.ts", "sub/Inner.ts", "top.ts"]);
    // The folders themselves are never returned as files.
    assert.deepEqual(rel(root, await findFilePaths({ folders: [root], include: "**/*sub*" })), []);
    remove(root);
  });

  it("walks a folder that is not a repository, skipping node_modules and .git", async () => {
    const root = temp();
    writeTree(root, { ...tree, ".git/config": "" });
    const sources: string[] = [];
    const found = await findFilePaths({ folders: [root], include: "**/*.ts", ...NO_GIT, onSource: (_root, source) => sources.push(source) });
    assert.deepEqual(sources, ["walk"]);
    assert.deepEqual(rel(root, found), [".hidden/e.ts", "a.ts", "dist/out.ts", "src/b.ts", "src/deep/c.ts"]);
    remove(root);
  });

  it("matches a path pattern", async () => {
    const root = temp();
    writeTree(root, tree);
    const found = await findFilePaths({ folders: [root], include: "src/*.md" });
    assert.deepEqual(rel(root, found), ["src/d.md"]);
    remove(root);
  });

  it("honours exclude, maxResults, braces and RelativePattern on both paths", async () => {
    const root = temp();
    writeTree(root, tree);
    const excluded = await findFilePaths({ folders: [root], include: "**/*.{ts,md}", exclude: "**/{dist,deep}/**", ...NO_GIT });
    assert.deepEqual(rel(root, excluded), [".hidden/e.ts", "a.ts", "src/b.ts", "src/d.md"]);
    assert.equal((await findFilePaths({ folders: [root], include: "**/*.ts", maxResults: 2, ...NO_GIT })).length, 2);
    const relative = await findFilePaths({ folders: [], include: new RelativePattern(path.join(root, "src"), "**/*.ts"), ...NO_GIT });
    assert.deepEqual(rel(root, relative), ["src/b.ts", "src/deep/c.ts"]);
    assert.deepEqual(await findFilePaths({ folders: [root], include: "**/*", isCancelled: () => true, ...NO_GIT }), []);
    if (gitAvailable) {
      execFileSync("git", ["init", "-q"], { cwd: root });
      writeTree(root, { ".gitignore": "dist/\nnode_modules/\n" });
      assert.deepEqual(rel(root, await findFilePaths({ folders: [root], include: "**/*.{ts,md}", exclude: "**/deep/**" })), [".hidden/e.ts", "a.ts", "src/b.ts", "src/d.md"]);
      assert.equal((await findFilePaths({ folders: [root], include: "**/*.ts", maxResults: 1 })).length, 1);
    }
    remove(root);
  });

  it("searches every workspace folder for a string pattern", async () => {
    const one = temp();
    const two = temp();
    writeTree(one, { "x.json": "" });
    writeTree(two, { "y.json": "" });
    const found = await findFilePaths({ folders: [one, two], include: "*.json", ...NO_GIT });
    assert.deepEqual(found.map((file) => path.basename(file)).sort(), ["x.json", "y.json"]);
    remove(one);
    remove(two);
  });
});

describe("dialog options", () => {
  it("maps open dialog options", () => {
    const options = openDialogOptions({ canSelectFiles: true, canSelectMany: true, title: "Pick", openLabel: "Choose", defaultUri: "/x", filters: { Markdown: ["md", ".markdown"], All: [] } }, "linux");
    assert.deepEqual(options.properties, ["openFile", "multiSelections"]);
    assert.equal(options.title, "Pick");
    assert.equal(options.buttonLabel, "Choose");
    assert.equal(options.defaultPath, "/x");
    assert.deepEqual(options.filters, [{ name: "Markdown", extensions: ["md", "markdown"] }, { name: "All", extensions: ["*"] }]);
  });

  it("picks folders, both (folders on Windows and Linux, as Electron can't do both there) and the default", () => {
    assert.deepEqual(openDialogOptions({ canSelectFiles: false, canSelectFolders: true }, "win32").properties, ["openDirectory", "createDirectory"]);
    assert.deepEqual(openDialogOptions({ canSelectFolders: true }, "win32").properties, ["openDirectory", "createDirectory"]);
    assert.deepEqual(openDialogOptions({ canSelectFolders: true }, "darwin").properties, ["openFile", "openDirectory", "createDirectory"]);
    assert.deepEqual(openDialogOptions({}, "linux").properties, ["openFile"]);
    assert.deepEqual(openDialogOptions({ canSelectFiles: false }, "linux").properties, ["openFile"]);
  });

  it("maps save dialog options and filters", () => {
    assert.deepEqual(saveDialogOptions({ saveLabel: "Export", title: "T", defaultUri: "/a/b.md", filters: { Markdown: ["*.md"] } }), { title: "T", buttonLabel: "Export", defaultPath: "/a/b.md", filters: [{ name: "Markdown", extensions: ["md"] }] });
    assert.equal(mapFilters(undefined), undefined);
    assert.equal(mapFilters({}), undefined);
  });
});

describe("atomic write", () => {
  it("writes a new file and replaces an existing one, leaving no temporary file", () => {
    const dir = temp();
    const file = path.join(dir, "sub", "a.txt");
    writeFileAtomic(file, "one");
    assert.equal(fs.readFileSync(file, "utf8"), "one");
    writeFileAtomic(file, "two\r\n");
    assert.equal(fs.readFileSync(file, "utf8"), "two\r\n");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["a.txt"]);
    remove(dir);
  });

  it("keeps the file's permissions", { skip: process.platform === "win32" }, () => {
    const dir = temp();
    const file = path.join(dir, "run.sh");
    fs.writeFileSync(file, "#!/bin/sh\n", { mode: 0o755 });
    writeFileAtomic(file, "#!/bin/sh\necho\n");
    assert.equal(fs.statSync(file).mode & 0o777, 0o755);
    remove(dir);
  });
});

describe("editor tabs in the saved layout", () => {
  it("keeps editor entries with their path, drops ones without", () => {
    const layout = parseLayout({
      active: 1,
      tabs: [
        { viewType: "argusChat", title: "Chat", index: 0 },
        { kind: "editor", viewType: "ignored", title: "a.md", uri: "/x/a.md" },
        { kind: "editor", title: "no path" },
        { kind: "editor", title: "b.json", uri: "/x/b.json" }
      ]
    });
    assert.deepEqual(layout.tabs.map((tab) => [tab.kind, tab.viewType, tab.uri, tab.index]), [[undefined, "argusChat", undefined, 0], ["editor", "argus.editor", "/x/a.md", 1], ["editor", "argus.editor", "/x/b.json", 2]]);
    assert.equal(layout.active, 1);
  });
});

// A window page that answers the dialogs the editor asks main about.
function fakeHost(answers: { confirm?: string; save?: string; overwrite?: string } = {}) {
  const calls: Array<{ method: string; params: any }> = [];
  const handlers = new Map<string, Array<(params: any) => void>>();
  const runtime: Runtime = {
    async call(method: string, params?: unknown) {
      calls.push({ method, params });
      if (method === "dialog.confirmSave") {
        return answers.confirm as any;
      }
      if (method === "dialog.confirmOverwrite") {
        return answers.overwrite as any;
      }
      if (method === "dialog.save") {
        return answers.save as any;
      }
      if (method === "file.write") {
        writeFileAtomic((params as any).path, (params as any).text);
      }
      return undefined as any;
    },
    notify: (method, params) => void calls.push({ method, params }),
    on(name, handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      return { dispose: () => handlers.set(name, (handlers.get(name) ?? []).filter((h) => h !== handler)) };
    },
    log: () => {}
  };
  return { runtime, calls, answers, push: (name: string, params: unknown) => (handlers.get(name) ?? []).forEach((h) => h(params)), sent: (name: string) => calls.filter((c) => c.method === name).map((c) => c.params) };
}

const created: Array<{ dispose(): void }> = [];

function setupEditors(options: { readOnlyRoot?: string; layout?: Parameters<ReturnType<typeof createTabs>["load"]>[0]; answers?: { confirm?: string; save?: string; overwrite?: string } } = {}) {
  const host = fakeHost(options.answers);
  const tabs = createTabs(host.runtime);
  const errors: string[] = [];
  const editors = createEditors(host.runtime, tabs, { readOnlyRoot: options.readOnlyRoot, workspaceFolders: () => [], showError: (message) => errors.push(message) });
  created.push(editors, tabs);
  if (options.layout) {
    tabs.load(options.layout, (saved) => (saved.kind === "editor" ? editors.restoreTab(saved) : undefined));
  }
  return { host, tabs, editors, errors };
}

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const edit = (line: number, character: number, text: string, endCharacter = character) => ({ from: { line, character }, to: { line, character: endCharacter }, text });

describe("editors", () => {
  // Watchers and timers of every editor set-up are released, so the test process can end.
  afterEach(() => {
    for (const item of created.splice(0)) {
      item.dispose();
    }
  });

  it("opens a file, shows it in a tab, and keeps the editor's copies up to date before events fire", async () => {
    const dir = temp();
    const file = path.join(dir, "notes.md");
    fs.writeFileSync(file, "# Title\r\nbody\r\n");
    const { host, tabs, editors } = setupEditors();
    const events: string[] = [];
    editors.workspace.onDidOpenTextDocument((d: TextDocumentImpl) => events.push(`open ${d.baseName}`));
    editors.window.onDidChangeActiveTextEditor((e: any) => events.push(`active ${e?.document.baseName}`));
    const opened = await editors.workspace.openTextDocument(Uri.file(file));
    assert.equal(opened.languageId, "markdown");
    assert.equal(opened.eol, 2);
    assert.equal(editors.workspace.textDocuments.length, 1);
    assert.equal(await editors.workspace.openTextDocument(file), opened, "the same document for the same file");
    assert.equal(editors.window.activeTextEditor, undefined);

    const editor = await editors.window.showTextDocument(opened, { selection: new Range(1, 0, 1, 2) });
    assert.equal(editors.window.activeTextEditor, editor);
    assert.deepEqual(editors.window.visibleTextEditors, [editor]);
    assert.deepEqual(events, ["open notes.md", "active notes.md"]);
    assert.equal(editor.selection.active.line, 1);
    assert.equal(editor.selection.active.character, 2);
    const open = host.sent("editor.open")[0];
    assert.equal(open.text, "# Title\nbody\n");
    assert.equal(open.eol, "\r\n");
    assert.equal(open.languageId, "markdown");
    assert.equal(open.readOnly, false);
    assert.ok(host.sent("editor.select").some((s) => s.reveal), "the selection is revealed");
    const tab = tabs.group.tabs[0];
    assert.ok(tab.input instanceof TabInputText);
    assert.equal(tab.input.uri.fsPath, Uri.file(file).fsPath);
    assert.equal(tab.label, "notes.md");
    assert.equal(tab.isActive, true);

    // Showing it again by Uri reuses the tab.
    assert.equal(await editors.window.showTextDocument(Uri.file(file)), editor);
    assert.equal(tabs.group.tabs.length, 1);
    remove(dir);
  });

  it("applies edits from the page: text, version, dirty marker and change events with ranges", async () => {
    const dir = temp();
    const file = path.join(dir, "a.json");
    fs.writeFileSync(file, '{"a":1}\n');
    const { host, tabs, editors } = setupEditors();
    const editor = await editors.window.showTextDocument(Uri.file(file));
    const d = editor.document as TextDocumentImpl;
    const id = host.sent("editor.open")[0].id;
    const changes: any[] = [];
    const tabEvents: any[] = [];
    editors.workspace.onDidChangeTextDocument((event: any) => {
      assert.equal(event.document.getText(), '{"a":12}\n', "text is updated before the event");
      changes.push(event);
    });
    tabs.tabsChanged.event((event) => tabEvents.push(event));
    host.push("editor.change", { id, base: 1, edits: [edit(0, 6, "2")], reason: 1 });
    assert.equal(d.version, 2);
    assert.equal(d.isDirty, true);
    assert.equal(tabs.group.tabs[0].isDirty, true);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].reason, 1);
    assert.deepEqual(changes[0].contentChanges.map((c: any) => [c.rangeOffset, c.rangeLength, c.text]), [[6, 0, "2"]]);
    assert.ok(tabEvents.some((event) => event.changed.includes(tabs.group.tabs[0])), "tabGroups hears the dirty change");

    // An edit based on an old version is refused and the page gets the real text.
    host.push("editor.change", { id, base: 1, edits: [edit(0, 0, "X", 1)] });
    assert.equal(d.getText(), '{"a":12}\n');
    const reset = host.sent("editor.reset").at(-1);
    assert.deepEqual([reset.text, reset.version, reset.dirty], ['{"a":12}\n', 2, true]);

    host.push("editor.selection", { id, kind: 2, selections: [{ anchor: { line: 0, character: 1 }, active: { line: 0, character: 3 } }] });
    assert.equal(editor.selection.anchor.character, 1);
    assert.equal(editor.selection.active.character, 3);
    remove(dir);
  });

  it("fires selection and visible range events with the editor, once per real change", async () => {
    const dir = temp();
    const file = path.join(dir, "a.ts");
    fs.writeFileSync(file, "a\nb\nc\nd\n");
    const { host, editors } = setupEditors();
    const editor = await editors.window.showTextDocument(Uri.file(file));
    const id = host.sent("editor.open")[0].id;
    const seen: any[] = [];
    editors.window.onDidChangeTextEditorSelection((event: any) => seen.push(["selection", event.textEditor === editor, event.kind, event.selections.length, event.textEditor.selection.active.line]));
    editors.window.onDidChangeTextEditorVisibleRanges((event: any) => seen.push(["visible", event.textEditor === editor, event.visibleRanges[0].start.line, event.visibleRanges[0].end.line]));
    const at2 = { id, kind: 1, selections: [{ anchor: { line: 2, character: 0 }, active: { line: 2, character: 0 } }] };
    host.push("editor.selection", at2);
    host.push("editor.selection", at2);
    host.push("editor.visible", { id, ranges: [{ start: 1, end: 3 }] });
    host.push("editor.visible", { id, ranges: [{ start: 1, end: 3 }] });
    assert.deepEqual(seen, [["selection", true, 1, 1, 2], ["visible", true, 1, 3]]);
    remove(dir);
  });

  it("saves through main, clears dirty, and fires onDidSaveTextDocument", async () => {
    const dir = temp();
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "hello\r\n");
    const { host, tabs, editors } = setupEditors();
    const editor = await editors.window.showTextDocument(Uri.file(file));
    const id = host.sent("editor.open")[0].id;
    host.push("editor.change", { id, base: 1, edits: [edit(0, 5, "!")] });
    const saved: string[] = [];
    editors.workspace.onDidSaveTextDocument((d: TextDocumentImpl) => saved.push(`${d.baseName}:${d.isDirty}`));
    host.push("editor.saveRequest", { id });
    await tick();
    assert.equal(fs.readFileSync(file, "utf8"), "hello!\r\n");
    assert.deepEqual(saved, ["a.txt:false"]);
    assert.equal(tabs.group.tabs[0].isDirty, false);
    assert.deepEqual(host.sent("editor.saved"), [{ id, version: 2 }]);
    assert.equal(await editor.document.save(), true);
    remove(dir);
  });

  it("becomes clean again when an undo returns to the saved text, and says so to the page", async () => {
    const dir = temp();
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "x");
    const { host, tabs, editors } = setupEditors();
    const editor = await editors.window.showTextDocument(Uri.file(file));
    const id = host.sent("editor.open")[0].id;
    host.push("editor.change", { id, base: 1, edits: [edit(0, 1, "y")] });
    assert.equal(editor.document.isDirty, true);
    assert.equal(host.sent("editor.dirty").length, 0);
    host.push("editor.change", { id, base: 2, edits: [edit(0, 1, "", 2)], reason: 1 });
    assert.equal(editor.document.isDirty, false);
    assert.equal(tabs.group.tabs[0].isDirty, false);
    assert.deepEqual(host.sent("editor.dirty"), [{ id, version: 3, dirty: false }]);
    remove(dir);
  });

  it("asks before saving over a file that changed on disk: cancel and discard leave it, overwrite writes", async () => {
    const dir = temp();
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "one");
    const { host, editors } = setupEditors({ answers: { overwrite: "cancel" } });
    const editor = await editors.window.showTextDocument(Uri.file(file));
    const id = host.sent("editor.open")[0].id;
    host.push("editor.change", { id, base: 1, edits: [edit(0, 3, "!")] });
    fs.writeFileSync(file, "OTHER");
    assert.equal(await editor.document.save(), false);
    assert.equal(fs.readFileSync(file, "utf8"), "OTHER");
    assert.equal(host.sent("dialog.confirmOverwrite")[0].name, "a.txt");
    host.answers.overwrite = "overwrite";
    assert.equal(await editor.document.save(), true);
    assert.equal(fs.readFileSync(file, "utf8"), "one!");
    // The save itself is not an outside change.
    host.push("editor.change", { id, base: 2, edits: [edit(0, 4, "?")] });
    assert.equal(await editor.document.save(), true);
    assert.equal(host.sent("dialog.confirmOverwrite").length, 2);
    // Discarding my changes takes the disk's text.
    host.push("editor.change", { id, base: 3, edits: [edit(0, 4, "?")] });
    fs.writeFileSync(file, "NEWER");
    host.answers.overwrite = "revert";
    assert.equal(await editor.document.save(), false);
    assert.equal(editor.document.getText(), "NEWER");
    assert.equal(editor.document.isDirty, false);
    remove(dir);
  });

  it("has no active editor when the page leaves for a page that is not an editor tab", async () => {
    const dir = temp();
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "x");
    const { host, editors } = setupEditors();
    await editors.window.showTextDocument(Uri.file(file));
    const id = host.sent("editor.open")[0].id;
    const seen: unknown[] = [];
    editors.window.onDidChangeActiveTextEditor((e: unknown) => seen.push(e));
    host.push("editor.viewState", { id, active: false });
    await tick(150);
    assert.equal(editors.window.activeTextEditor, undefined);
    assert.deepEqual(seen, [undefined]);
    host.push("editor.viewState", { id, active: true });
    assert.equal((editors.window.activeTextEditor as any).document.baseName, "a.txt");
    remove(dir);
  });

  it("asks before closing a dirty tab: cancel keeps it, discard closes it without writing, save writes first", async () => {
    const dir = temp();
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "x");
    const { host, tabs, editors } = setupEditors({ answers: { confirm: "cancel" } });
    const editor = await editors.window.showTextDocument(Uri.file(file));
    const id = host.sent("editor.open")[0].id;
    const events: string[] = [];
    editors.workspace.onDidCloseTextDocument((d: TextDocumentImpl) => events.push(`close ${d.baseName} ${d.isClosed}`));
    host.push("editor.change", { id, base: 1, edits: [edit(0, 1, "y")] });
    host.push("editor.closeRequest", { id });
    await tick();
    assert.equal(tabs.group.tabs.length, 1);
    assert.equal(host.sent("dialog.confirmSave")[0].name, "a.txt");
    host.answers.confirm = "discard";
    host.push("editor.closeRequest", { id });
    await tick();
    assert.equal(tabs.group.tabs.length, 0);
    assert.equal(fs.readFileSync(file, "utf8"), "x");
    assert.deepEqual(events, ["close a.txt true"]);
    assert.equal(host.sent("editor.close").length, 1);
    assert.equal(editors.window.activeTextEditor, undefined);
    assert.equal(editors.workspace.textDocuments.length, 0);

    // Save and close.
    host.answers.confirm = "save";
    const again = await editors.window.showTextDocument(Uri.file(file));
    assert.notEqual(again, editor);
    const id2 = host.sent("editor.open").at(-1).id;
    host.push("editor.change", { id: id2, base: 1, edits: [edit(0, 1, "z")] });
    host.push("editor.closeRequest", { id: id2 });
    await tick(50);
    assert.equal(fs.readFileSync(file, "utf8"), "xz");
    assert.equal(tabs.group.tabs.length, 0);
    remove(dir);
  });

  it("closes a clean tab without asking, and the next tab becomes the active editor", async () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, "a.txt"), "a");
    fs.writeFileSync(path.join(dir, "b.txt"), "b");
    const { host, tabs, editors } = setupEditors();
    const a = await editors.window.showTextDocument(Uri.file(path.join(dir, "a.txt")));
    const b = await editors.window.showTextDocument(Uri.file(path.join(dir, "b.txt")));
    assert.equal(editors.window.activeTextEditor, b);
    const active: any[] = [];
    editors.window.onDidChangeActiveTextEditor((e: any) => active.push(e));
    host.push("editor.closeRequest", { id: host.sent("editor.open")[1].id });
    await tick();
    assert.equal(host.sent("dialog.confirmSave").length, 0);
    assert.equal(editors.window.activeTextEditor, a);
    assert.deepEqual(active, [a]);
    assert.equal(tabs.group.activeTab, tabs.group.tabs[0]);
    remove(dir);
  });

  it("keeps files under the app's folder read-only", async () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, "a.txt"), "a");
    const { host, editors, errors } = setupEditors({ readOnlyRoot: dir });
    const editor = await editors.window.showTextDocument(Uri.file(path.join(dir, "a.txt")));
    assert.equal(host.sent("editor.open")[0].readOnly, true);
    assert.equal(await editor.document.save(), false);
    assert.equal(errors.length, 1);
    remove(dir);
  });

  it("opens untitled documents with content and language, and saves them to a file", async () => {
    const dir = temp();
    const target = path.join(dir, "out.md");
    const { host, tabs, editors } = setupEditors({ answers: { save: target } });
    const untitled = await editors.workspace.openTextDocument({ content: "# hi", language: "markdown" });
    assert.equal(untitled.isUntitled, true);
    assert.equal(untitled.languageId, "markdown");
    assert.equal(untitled.isDirty, true);
    assert.equal(untitled.getText(), "# hi");
    await editors.window.showTextDocument(untitled);
    assert.equal(tabs.snapshot().tabs.length, 0, "untitled documents are not restored");
    assert.equal(await untitled.save(), true);
    assert.equal(fs.readFileSync(target, "utf8"), "# hi");
    assert.equal(untitled.isClosed, true);
    assert.equal((editors.window.activeTextEditor as any).document.uri.fsPath, Uri.file(target).fsPath);
    assert.equal(tabs.group.tabs.length, 1);
    assert.equal(host.sent("editor.close").length, 1);
    remove(dir);
  });

  it("rejects a missing file and a binary file with a clear message", async () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([1, 2, 0, 3]));
    const { editors } = setupEditors();
    await assert.rejects(editors.workspace.openTextDocument(path.join(dir, "nope.txt")), /Unable to read file/);
    await assert.rejects(editors.workspace.openTextDocument(path.join(dir, "bin.dat")), /binary/);
    remove(dir);
  });

  it("puts editor tabs in the saved layout and brings them back, dropping files that are gone", async () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, "a.txt"), "a");
    fs.writeFileSync(path.join(dir, "b.txt"), "b");
    const first = setupEditors();
    await first.editors.window.showTextDocument(Uri.file(path.join(dir, "a.txt")));
    await first.editors.window.showTextDocument(Uri.file(path.join(dir, "b.txt")));
    const layout = first.tabs.snapshot();
    assert.deepEqual(layout.tabs.map((tab) => [tab.kind, tab.title, tab.uri]), [["editor", "a.txt", Uri.file(path.join(dir, "a.txt")).fsPath], ["editor", "b.txt", Uri.file(path.join(dir, "b.txt")).fsPath]]);
    assert.equal(layout.active, 1);

    fs.rmSync(path.join(dir, "a.txt"));
    const second = setupEditors({ layout: parseLayout(JSON.parse(JSON.stringify(layout))) });
    assert.ok(second.tabs.group.tabs[0].input instanceof TabInputText, "a restored tab is a TabInputText at once");
    assert.equal(second.tabs.group.tabs.length, 2);
    second.tabs.replay();
    assert.equal(second.host.sent("editor.open")[0].placeholder, true);
    await second.editors.loadRestored();
    assert.equal(second.tabs.group.tabs.length, 1, "the missing file's tab is dropped");
    assert.equal(second.tabs.group.tabs[0].label, "b.txt");
    assert.equal(second.editors.window.activeTextEditor?.document.baseName, "b.txt");
    const reopened = second.host.sent("editor.open").at(-1);
    assert.equal(reopened.text, "b");
    assert.equal(reopened.placeholder, false);
    remove(dir);
  });

  it("reloads a clean document when the file changes on disk, and leaves a dirty one alone", async () => {
    const dir = temp();
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "one\n");
    const { host, editors } = setupEditors();
    const editor = await editors.window.showTextDocument(Uri.file(file));
    const id = host.sent("editor.open")[0].id;
    const changes: any[] = [];
    editors.workspace.onDidChangeTextDocument((event: any) => changes.push(event));
    fs.writeFileSync(file, "two\n");
    for (let i = 0; i < 60 && changes.length === 0; i++) {
      await tick(50);
    }
    assert.equal(editor.document.getText(), "two\n");
    assert.equal(editor.document.isDirty, false);
    assert.equal(changes.length, 1);
    assert.equal(host.sent("editor.reset").at(-1).text, "two\n");
    // Dirty: an outside change does not overwrite the edits.
    host.push("editor.change", { id, base: 2, edits: [edit(0, 3, "!")] });
    fs.writeFileSync(file, "three\n");
    await tick(600);
    assert.equal(editor.document.getText(), "two!\n");
    remove(dir);
  });
});
