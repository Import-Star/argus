// Text documents and text editors. The extension host owns the documents (text, version, dirty state, events); the
// window page shows one CodeMirror editor per open document and reports what the person does: edits, selections,
// the visible lines, which tab is in front, save and close requests. Everything the extension reads synchronously
// (document text, selection, activeTextEditor) is a local copy that is updated before the matching event fires.
//
// Wire (all prefixed "editor."), host to page: open, reset, edit, saved, select, focus, close.
// Page to host: change, selection, visible, viewState, saveRequest, closeRequest.
import fs from "node:fs/promises";
import { watch } from "node:fs";
import path from "node:path";
import { EDITOR_VIEW_TYPE } from "../shared/layout.ts";
import type { SavedTab } from "../shared/layout.ts";
import type { Runtime } from "./runtime.ts";
import type { Tabs } from "./tabs.ts";
import { TextDocumentImpl } from "./textDocument.ts";
import type { ContentChange, RawEdit } from "./textDocument.ts";
import { EventEmitter, Position, Range, Selection, TabInputText, Uri } from "./types.ts";
import type { UriType } from "./types.ts";

export interface EditorsDeps {
  // The app's own install folder: files under it open read-only (only when packaged).
  readOnlyRoot: string | undefined;
  workspaceFolders(): string[];
  // Shows an error the way window.showErrorMessage does.
  showError(message: string): void;
}

interface WirePosition {
  line: number;
  character: number;
}

interface EditorRecord {
  id: string;
  tab: any;
  // The file (or untitled name) this tab is for; the document is there once it has been read.
  uri: UriType;
  doc: TextDocumentImpl | undefined;
  editor: any;
  selections: Selection[];
  visibleRanges: Range[];
  watcher: ReturnType<typeof watch> | undefined;
  reloadTimer: ReturnType<typeof setTimeout> | undefined;
  // The page was told about the tab (it needs the text before it can show one).
  opened: boolean;
  saving: Promise<boolean> | undefined;
  closing: boolean;
}

const KIND_KEYBOARD = 1;
const KIND_MOUSE = 2;
const KIND_COMMAND = 3;

// A document nobody has a tab for is closed this long after it was last asked for.
const IDLE_CLOSE_MS = 60000;

function keyOf(uri: UriType): string {
  if (uri.scheme !== "file") {
    return uri.toString();
  }
  const fsPath = path.resolve(uri.fsPath);
  return process.platform === "win32" || process.platform === "darwin" ? fsPath.toLowerCase() : fsPath;
}

function isUnder(file: string, folder: string): boolean {
  const relative = path.relative(folder, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

const toWire = (position: Position): WirePosition => ({ line: position.line, character: position.character });

function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8000).includes(0);
}

export function createEditors(runtime: Runtime, tabs: Tabs, deps: EditorsDeps) {
  const openEmitter = new EventEmitter<TextDocumentImpl>();
  const closeEmitter = new EventEmitter<TextDocumentImpl>();
  const changeEmitter = new EventEmitter<{ document: TextDocumentImpl; contentChanges: ContentChange[]; reason: number | undefined }>();
  const saveEmitter = new EventEmitter<TextDocumentImpl>();
  const activeEmitter = new EventEmitter<any>();
  const selectionEmitter = new EventEmitter<{ textEditor: any; selections: Selection[]; kind: number | undefined }>();
  const visibleRangesEmitter = new EventEmitter<{ textEditor: any; visibleRanges: Range[] }>();
  const visibleEditorsEmitter = new EventEmitter<any[]>();

  const records = new Map<string, EditorRecord>();
  const byKey = new Map<string, EditorRecord>();
  // Documents opened without a tab (openTextDocument alone), with when they were last used.
  const loose = new Map<string, { doc: TextDocumentImpl; used: number }>();
  const docs = new Map<string, TextDocumentImpl>();
  let nextId = 1;
  let untitledCount = 0;
  let lastActive: any;

  const recordOfTab = (tab: any) => [...records.values()].find((record) => record.tab === tab);
  const recordOfDoc = (doc: TextDocumentImpl) => [...records.values()].find((record) => record.doc === doc);
  const activeEditor = () => recordOfTab(tabs.group.activeTab)?.editor;
  const visibleEditors = () => {
    const active = activeEditor();
    return active ? [active] : [];
  };
  const isReadOnly = (uri: UriType) => uri.scheme === "file" && Boolean(deps.readOnlyRoot) && isUnder(path.resolve(uri.fsPath), path.resolve(deps.readOnlyRoot!));

  // --- documents ---------------------------------------------------------------------------------------------

  function register(doc: TextDocumentImpl): void {
    docs.set(keyOf(doc.uri), doc);
    doc.saveHandler = (target) => save(target);
    openEmitter.fire(doc);
  }

  function unregister(doc: TextDocumentImpl): void {
    if (doc.isClosed) {
      return;
    }
    doc.isClosed = true;
    docs.delete(keyOf(doc.uri));
    loose.delete(keyOf(doc.uri));
    closeEmitter.fire(doc);
  }

  async function readFile(uri: UriType): Promise<string> {
    let buffer: Buffer;
    try {
      buffer = await fs.readFile(uri.fsPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new Error(code === "ENOENT" ? `Unable to read file '${uri.fsPath}' (Error: Unable to resolve nonexistent file '${uri.fsPath}')` : `Unable to read file '${uri.fsPath}' (${(error as Error).message})`);
    }
    if (looksBinary(buffer)) {
      throw new Error(`The file '${uri.fsPath}' seems to be binary and cannot be opened as text`);
    }
    return buffer.toString("utf8");
  }

  function newUntitled(content = "", languageId?: string): TextDocumentImpl {
    untitledCount += 1;
    const doc = new TextDocumentImpl(Uri.from({ scheme: "untitled", path: `Untitled-${untitledCount}` }), content, { languageId: languageId ?? "plaintext", untitled: true });
    // Content given up front is not "saved": the document starts dirty, as in VS Code.
    if (content) {
      doc.savedVersion = undefined;
      doc.savedText = undefined;
    }
    register(doc);
    return doc;
  }

  async function openDocument(arg?: UriType | string | { content?: string; language?: string }): Promise<TextDocumentImpl> {
    if (arg === undefined || (typeof arg === "object" && !("scheme" in arg) && !("fsPath" in arg))) {
      const options = arg as { content?: string; language?: string } | undefined;
      return newUntitled(options?.content ?? "", options?.language);
    }
    const uri = typeof arg === "string" ? Uri.file(arg) : (arg as UriType);
    if (uri.scheme === "untitled") {
      const known = docs.get(keyOf(uri));
      if (known) {
        return known;
      }
      throw new Error(`Cannot open ${uri.toString()}: no such untitled document`);
    }
    if (uri.scheme !== "file") {
      throw new Error(`Cannot open ${uri.toString()}: only files can be opened as text in Argus Desktop`);
    }
    const key = keyOf(uri);
    const known = docs.get(key);
    if (known) {
      const entry = loose.get(key);
      if (entry) {
        entry.used = Date.now();
        // Nobody has it open in a tab, so nothing watches the file: pick up what changed since.
        await refreshFromDisk(known);
      }
      return known;
    }
    const raw = await readFile(uri);
    const doc = new TextDocumentImpl(uri, raw);
    doc.diskRaw = raw;
    // Two callers may have raced to open the same file.
    const raced = docs.get(key);
    if (raced) {
      return raced;
    }
    register(doc);
    if (!byKey.has(key)) {
      loose.set(key, { doc, used: Date.now() });
    }
    return doc;
  }

  // The file changed on disk and the document has no unsaved edits: take the new text.
  async function refreshFromDisk(doc: TextDocumentImpl): Promise<void> {
    if (doc.isDirty || doc.isUntitled || doc.isClosed) {
      return;
    }
    let text: string;
    try {
      text = await readFile(doc.uri);
    } catch {
      return;
    }
    if (doc.isDirty || doc.isClosed) {
      return;
    }
    applyDiskText(doc, text);
  }

  // Takes the file's text as the document's text and saved state (a reload, or reverting after an outside change).
  function applyDiskText(doc: TextDocumentImpl, text: string): void {
    doc.diskRaw = text;
    const wasDirty = doc.isDirty;
    const change = doc.replaceAll(text);
    if (!change) {
      doc.savedVersion = doc.version;
      doc.savedText = doc.lfText();
      const unchanged = recordOfDoc(doc);
      if (unchanged && wasDirty) {
        dirtyChanged(unchanged);
        runtime.notify("editor.dirty", { id: unchanged.id, version: doc.version, dirty: false }, { ui: true });
      }
      return;
    }
    doc.savedVersion = doc.version;
    doc.savedText = doc.lfText();
    const record = recordOfDoc(doc);
    if (record) {
      runtime.notify("editor.reset", { id: record.id, text: doc.lfText(), version: doc.version, dirty: doc.isDirty }, { ui: true });
      record.selections = record.selections.map((selection) => new Selection(doc.validatePosition(selection.anchor), doc.validatePosition(selection.active)));
    }
    changeEmitter.fire({ document: doc, contentChanges: [change], reason: undefined });
  }

  function dirtyChanged(record: EditorRecord): void {
    const dirty = Boolean(record.doc?.isDirty);
    if (record.tab.isDirty !== dirty) {
      record.tab.isDirty = dirty;
      tabs.fireChanged(record.tab);
    }
  }

  // --- tabs --------------------------------------------------------------------------------------------------

  function makeRecord(uri: UriType, doc: TextDocumentImpl | undefined): EditorRecord {
    const id = `editor-${nextId++}`;
    const label = uri.scheme === "file" ? path.basename(uri.fsPath) : uri.path;
    const tab = { label, input: new TabInputText(uri), group: tabs.group, isActive: false, isDirty: false, isPinned: false, isPreview: false };
    const record: EditorRecord = { id, tab, uri, doc, editor: undefined, selections: [new Selection(0, 0, 0, 0)], visibleRanges: [new Range(0, 0, 0, 0)], watcher: undefined, reloadTimer: undefined, opened: false, saving: undefined, closing: false };
    records.set(id, record);
    return record;
  }

  const entryOf = (record: EditorRecord) => ({
    saved: (): Omit<SavedTab, "index"> | undefined => (record.uri.scheme === "file" ? { kind: "editor", viewType: EDITOR_VIEW_TYPE, title: record.tab.label, uri: record.uri.fsPath } : undefined),
    replay: () => sendOpen(record, { replay: true })
  });

  function makeEditor(record: EditorRecord): any {
    const doc = record.doc!;
    const editor: any = {
      document: doc,
      get selection() {
        return record.selections[0];
      },
      set selection(value: Selection) {
        setSelections(record, [value], KIND_COMMAND, true);
      },
      get selections() {
        return record.selections;
      },
      set selections(value: Selection[]) {
        setSelections(record, value, KIND_COMMAND, true);
      },
      get visibleRanges() {
        return record.visibleRanges;
      },
      viewColumn: 1,
      options: { tabSize: 4, insertSpaces: true, cursorStyle: 1, lineNumbers: 1 },
      revealRange(range: Range) {
        runtime.notify("editor.select", { id: record.id, reveal: { start: toWire(range.start), end: toWire(range.end) } }, { ui: true });
      },
      show() {
        void showRecord(record, false);
      },
      hide() {
        void closeRecord(record);
      },
      setDecorations() {},
      edit(callback: (builder: unknown) => void) {
        return Promise.resolve(editWith(record, callback));
      }
    };
    record.editor = editor;
    return editor;
  }

  function sendOpen(record: EditorRecord, extra: Record<string, unknown> = {}): void {
    const doc = record.doc;
    record.opened = true;
    runtime.notify(
      "editor.open",
      {
        id: record.id,
        title: record.tab.label,
        uri: record.uri.scheme === "file" ? record.uri.fsPath : record.uri.toString(),
        languageId: doc?.languageId ?? "plaintext",
        placeholder: !doc,
        text: doc?.lfText() ?? "",
        version: doc?.version ?? 0,
        eol: doc?.eolString ?? "\n",
        readOnly: isReadOnly(record.uri),
        active: record.tab.isActive,
        dirty: Boolean(doc?.isDirty),
        selections: record.selections.map((selection) => ({ anchor: toWire(selection.anchor), active: toWire(selection.active) })),
        ...extra
      },
      { ui: true }
    );
  }

  // Tabs for the files the last run had open. They are in tabGroups.all at once; the files are read right after.
  function restoreTab(saved: SavedTab): { tab: any; entry: ReturnType<typeof entryOf> } | undefined {
    if (!saved.uri) {
      return undefined;
    }
    const uri = Uri.file(saved.uri);
    const record = makeRecord(uri, undefined);
    record.tab.label = saved.title;
    byKey.set(keyOf(uri), record);
    return { tab: record.tab, entry: entryOf(record) };
  }

  async function loadRestored(): Promise<void> {
    for (const record of [...records.values()]) {
      if (record.doc || !record.uri) {
        continue;
      }
      try {
        const doc = await openDocument(record.uri);
        loose.delete(keyOf(doc.uri));
        if (record.doc || record.closing) {
          continue;
        }
        record.doc = doc;
        makeEditor(record);
        watchFile(record);
        if (record.opened) {
          sendOpen(record, { replay: true });
        }
        syncActive();
      } catch (error) {
        runtime.log(`not restoring the editor tab for ${record.uri.fsPath}: ${(error as Error).message}`);
        await closeRecord(record, { force: true });
      }
    }
  }

  async function showRecord(record: EditorRecord, preserveFocus: boolean): Promise<void> {
    if (preserveFocus) {
      return;
    }
    if (tabs.group.activeTab !== record.tab) {
      tabs.activate(record.tab);
    }
    runtime.notify("editor.focus", { id: record.id }, { ui: true });
  }

  async function showTextDocument(documentOrUri: TextDocumentImpl | UriType, columnOrOptions?: unknown, preserveFocusArg?: boolean): Promise<any> {
    const options = (typeof columnOrOptions === "object" && columnOrOptions !== null ? columnOrOptions : {}) as { preserveFocus?: boolean; selection?: Range; preview?: boolean };
    const preserveFocus = Boolean(options.preserveFocus ?? preserveFocusArg);
    const doc = documentOrUri instanceof TextDocumentImpl ? documentOrUri : await openDocument(documentOrUri as UriType);
    if (doc.isClosed) {
      // A document that was closed comes back as a new one.
      return showTextDocument(await openDocument(doc.uri), columnOrOptions, preserveFocusArg);
    }
    let record = recordOfDoc(doc) ?? byKey.get(keyOf(doc.uri));
    if (record && !record.doc) {
      // A restored tab whose file was still being read.
      record.doc = doc;
      makeEditor(record);
      watchFile(record);
      if (record.opened) {
        sendOpen(record, { replay: true });
      }
      syncActive();
    }
    if (!record) {
      record = makeRecord(doc.uri, doc);
      loose.delete(keyOf(doc.uri));
      byKey.set(keyOf(doc.uri), record);
      makeEditor(record);
      watchFile(record);
      // A tab opened beside an active one with preserveFocus stays behind, as in VS Code.
      tabs.track(record.tab, entryOf(record), { activate: !preserveFocus || !tabs.group.activeTab });
      sendOpen(record, { preserveFocus });
      syncActive();
    } else {
      await showRecord(record, preserveFocus);
    }
    if (options.selection) {
      const range = doc.validateRange(options.selection);
      setSelections(record, [new Selection(range.start, range.end)], KIND_COMMAND, true);
      runtime.notify("editor.select", { id: record.id, reveal: { start: toWire(range.start), end: toWire(range.end) } }, { ui: true });
    }
    return record.editor;
  }

  // The editor in front changed (or has just been read): tell the extension.
  function syncActive(): void {
    const now = activeEditor();
    if (now === lastActive) {
      return;
    }
    lastActive = now;
    activeEmitter.fire(now);
    visibleEditorsEmitter.fire(visibleEditors());
  }
  const activeSubscription = tabs.activeChanged.event(() => syncActive());

  async function closeRecord(record: EditorRecord, options: { force?: boolean } = {}): Promise<boolean> {
    if (record.closing) {
      return false;
    }
    const doc = record.doc;
    if (doc?.isDirty && !options.force) {
      const choice = await runtime.call<"save" | "discard" | "cancel">("dialog.confirmSave", { name: record.tab.label }, { ui: false });
      if (choice === "cancel" || choice === undefined) {
        return false;
      }
      if (choice === "save" && !(await save(doc))) {
        return false;
      }
    }
    if (record.closing) {
      return false;
    }
    record.closing = true;
    clearTimeout(record.reloadTimer);
    record.watcher?.close();
    records.delete(record.id);
    byKey.delete(keyOf(record.uri));
    tabs.untrack(record.tab);
    runtime.notify("editor.close", { id: record.id }, { ui: true });
    if (doc) {
      unregister(doc);
    }
    syncActive();
    return true;
  }

  // --- editing -----------------------------------------------------------------------------------------------

  function applyWire(record: EditorRecord, edits: RawEdit[], reason: number | undefined): void {
    const doc = record.doc!;
    const changes = doc.applyEdits(edits);
    if (changes.length === 0) {
      return;
    }
    // Positions after the edits may no longer exist.
    record.selections = record.selections.map((selection) => new Selection(doc.validatePosition(selection.anchor), doc.validatePosition(selection.active)));
    dirtyChanged(record);
    // Undoing back to the saved text leaves the document clean: tell the page, whose own guess is "dirty".
    if (!doc.isDirty) {
      runtime.notify("editor.dirty", { id: record.id, version: doc.version, dirty: false }, { ui: true });
    }
    changeEmitter.fire({ document: doc, contentChanges: changes, reason });
  }

  function onChange(params: { id: string; base: number; edits: RawEdit[]; reason?: number }): void {
    const record = records.get(params.id);
    const doc = record?.doc;
    if (!record || !doc) {
      return;
    }
    if (params.base !== doc.version) {
      // The page's text and ours disagree (a reload from disk crossed an edit): ours wins.
      runtime.log(`editor ${record.tab.label}: change based on version ${params.base} but the document is at ${doc.version}; sending the text again`);
      runtime.notify("editor.reset", { id: record.id, text: doc.lfText(), version: doc.version, dirty: doc.isDirty }, { ui: true });
      return;
    }
    applyWire(record, params.edits, params.reason);
  }

  function editWith(record: EditorRecord, callback: (builder: unknown) => void): boolean {
    const doc = record.doc!;
    const edits: RawEdit[] = [];
    const add = (range: Range, text: string) => edits.push({ from: toWire(range.start), to: toWire(range.end), text });
    const asRange = (location: Range | Position) => (location instanceof Range ? location : new Range(location, location));
    callback({
      replace: (location: Range | Position, value: string) => add(asRange(location), value),
      insert: (position: Position, value: string) => add(new Range(position, position), value),
      delete: (range: Range) => add(range, ""),
      setEndOfLine() {}
    });
    if (edits.length === 0 || isReadOnly(doc.uri)) {
      return false;
    }
    const record2 = record;
    applyWire(record2, edits, undefined);
    runtime.notify("editor.edit", { id: record.id, version: doc.version, edits, dirty: doc.isDirty }, { ui: true });
    return true;
  }

  function setSelections(record: EditorRecord, next: readonly Selection[], kind: number | undefined, tellPage: boolean): void {
    const doc = record.doc;
    if (!doc) {
      return;
    }
    const clamped = (next.length ? next : [new Selection(0, 0, 0, 0)]).map((selection) => new Selection(doc.validatePosition(selection.anchor), doc.validatePosition(selection.active)));
    const same = clamped.length === record.selections.length && clamped.every((selection, index) => selection.anchor.isEqual(record.selections[index].anchor) && selection.active.isEqual(record.selections[index].active));
    if (same) {
      return;
    }
    record.selections = clamped;
    if (tellPage) {
      runtime.notify("editor.select", { id: record.id, selections: clamped.map((selection) => ({ anchor: toWire(selection.anchor), active: toWire(selection.active) })) }, { ui: true });
    }
    selectionEmitter.fire({ textEditor: record.editor, selections: clamped, kind });
  }

  // --- saving ------------------------------------------------------------------------------------------------

  function save(doc: TextDocumentImpl): Promise<boolean> {
    const record = recordOfDoc(doc);
    if (record?.saving) {
      return record.saving;
    }
    const run = doSave(doc, record).finally(() => {
      if (record) {
        record.saving = undefined;
      }
    });
    if (record) {
      record.saving = run;
    }
    return run;
  }

  async function doSave(doc: TextDocumentImpl, record: EditorRecord | undefined): Promise<boolean> {
    if (doc.isClosed) {
      return false;
    }
    if (isReadOnly(doc.uri)) {
      deps.showError(`${doc.baseName} is read-only (it is part of the app).`);
      return false;
    }
    if (doc.isUntitled) {
      return saveUntitled(doc, record);
    }
    const version = doc.version;
    const lf = doc.lfText();
    const text = doc.fileText();
    if (doc.diskRaw !== undefined && !(await confirmOverwrite(doc, record))) {
      return false;
    }
    try {
      await runtime.call("file.write", { path: doc.uri.fsPath, text });
    } catch (error) {
      deps.showError(`Could not save ${doc.baseName}: ${(error as Error).message}`);
      return false;
    }
    doc.savedVersion = version;
    doc.savedText = lf;
    doc.diskRaw = text;
    if (record) {
      runtime.notify("editor.saved", { id: record.id, version }, { ui: true });
      dirtyChanged(record);
    }
    saveEmitter.fire(doc);
    return true;
  }

  // The file changed on disk since this document read or wrote it: ask before overwriting. False = do not save.
  async function confirmOverwrite(doc: TextDocumentImpl, record: EditorRecord | undefined): Promise<boolean> {
    let onDisk: string | undefined;
    try {
      onDisk = await readFile(doc.uri);
    } catch {
      return true; // gone or unreadable: saving recreates it
    }
    if (onDisk === doc.diskRaw) {
      return true;
    }
    const choice = await runtime.call<"overwrite" | "revert" | "cancel">("dialog.confirmOverwrite", { name: doc.baseName }, { ui: false });
    if (choice === "overwrite") {
      return true;
    }
    if (choice === "revert") {
      applyDiskText(doc, onDisk);
      if (record) {
        dirtyChanged(record);
      }
    }
    return false;
  }

  async function saveUntitled(doc: TextDocumentImpl, record: EditorRecord | undefined): Promise<boolean> {
    const folder = deps.workspaceFolders()[0] ?? "";
    const picked = await runtime.call<string | undefined>("dialog.save", { defaultUri: path.join(folder, doc.baseName), title: "Save As" }, { ui: true });
    if (!picked) {
      return false;
    }
    try {
      await runtime.call("file.write", { path: picked, text: doc.fileText() });
    } catch (error) {
      deps.showError(`Could not save ${path.basename(picked)}: ${(error as Error).message}`);
      return false;
    }
    // The untitled document is replaced by one for the file, in the same place.
    if (record) {
      await closeRecord(record, { force: true });
    } else {
      unregister(doc);
    }
    const saved = await openDocument(Uri.file(picked));
    await showTextDocument(saved);
    saveEmitter.fire(saved);
    return true;
  }

  // --- the file changes on disk --------------------------------------------------------------------------------

  function watchFile(record: EditorRecord): void {
    const doc = record.doc;
    if (!doc || doc.isUntitled || record.watcher) {
      return;
    }
    const dir = path.dirname(doc.uri.fsPath);
    const name = path.basename(doc.uri.fsPath);
    try {
      record.watcher = watch(dir, (_event, changed) => {
        if (changed && changed.toString() !== name) {
          return;
        }
        clearTimeout(record.reloadTimer);
        record.reloadTimer = setTimeout(() => void refreshFromDisk(doc), 100);
        record.reloadTimer.unref?.();
      });
      record.watcher.on("error", () => {});
      // A watcher alone must not keep the process alive.
      record.watcher.unref();
    } catch (error) {
      runtime.log(`not watching ${doc.uri.fsPath}: ${(error as Error).message}`);
    }
  }

  // Documents opened without a tab are closed once nothing has asked for them for a while.
  const sweep = setInterval(() => {
    const cutoff = Date.now() - IDLE_CLOSE_MS;
    for (const [key, entry] of [...loose]) {
      if (entry.used < cutoff && !recordOfDoc(entry.doc)) {
        loose.delete(key);
        unregister(entry.doc);
      }
    }
  }, 15000);
  sweep.unref?.();

  // --- what the window page says -------------------------------------------------------------------------------

  const subscriptions = [
    runtime.on("editor.change", onChange),
    runtime.on("editor.selection", (params: { id: string; selections: Array<{ anchor: WirePosition; active: WirePosition }>; kind?: number }) => {
      const record = records.get(params.id);
      if (record?.doc) {
        setSelections(record, params.selections.map((entry) => new Selection(entry.anchor.line, entry.anchor.character, entry.active.line, entry.active.character)), params.kind ?? KIND_KEYBOARD, false);
      }
    }),
    runtime.on("editor.visible", (params: { id: string; ranges: Array<{ start: number; end: number }> }) => {
      const record = records.get(params.id);
      const doc = record?.doc;
      if (!record || !doc) {
        return;
      }
      const ranges = params.ranges.map((entry) => doc.validateRange(new Range(entry.start, 0, entry.end, Number.MAX_SAFE_INTEGER)));
      const same = ranges.length === record.visibleRanges.length && ranges.every((range, index) => range.isEqual(record.visibleRanges[index]));
      if (!same) {
        record.visibleRanges = ranges;
        visibleRangesEmitter.fire({ textEditor: record.editor, visibleRanges: ranges });
      }
    }),
    runtime.on("editor.viewState", (params: { id: string; active: boolean }) => {
      const record = records.get(params.id);
      if (record && params.active) {
        tabs.activate(record.tab);
      } else if (record && !params.active && tabs.group.activeTab === record.tab) {
        // Left for the Logs tab (or another page that is no tab of ours): no editor is in front, unless another tab claims
        // the front within a moment (switching to another tab reports both changes).
        const timer = setTimeout(() => {
          if (tabs.group.activeTab === record.tab && records.get(record.id) === record) {
            tabs.activate(undefined);
          }
        }, 60);
        timer.unref?.();
      }
    }),
    runtime.on("editor.saveRequest", (params: { id: string }) => {
      const doc = records.get(params.id)?.doc;
      if (doc) {
        void save(doc);
      }
    }),
    runtime.on("editor.closeRequest", (params: { id: string }) => {
      const record = records.get(params.id);
      if (record) {
        void closeRecord(record).catch((error) => runtime.log(`closing ${record.tab.label}: ${error}`));
      }
    })
  ];

  return {
    workspace: {
      get textDocuments() {
        return [...docs.values()];
      },
      openTextDocument: openDocument,
      onDidOpenTextDocument: openEmitter.event,
      onDidCloseTextDocument: closeEmitter.event,
      onDidChangeTextDocument: changeEmitter.event,
      onDidSaveTextDocument: saveEmitter.event
    },
    window: {
      get activeTextEditor() {
        return activeEditor();
      },
      get visibleTextEditors() {
        return visibleEditors();
      },
      showTextDocument,
      onDidChangeActiveTextEditor: activeEmitter.event,
      onDidChangeVisibleTextEditors: visibleEditorsEmitter.event,
      onDidChangeTextEditorSelection: selectionEmitter.event,
      onDidChangeTextEditorVisibleRanges: visibleRangesEmitter.event
    },
    restoreTab,
    // A file or folder was renamed on disk: the tabs for it (or for files under it) are closed and opened again at the
    // new path (the active one stays in front), so a later save does not recreate the old file. A tab with unsaved
    // changes is left as it is; its names are returned.
    async renamed(from: string, to: string): Promise<string[]> {
      const kept: string[] = [];
      const old = path.resolve(from);
      for (const record of [...records.values()]) {
        if (record.uri.scheme !== "file") {
          continue;
        }
        const file = path.resolve(record.uri.fsPath);
        const same = keyOf(record.uri) === keyOf(Uri.file(old));
        if (!same && !isUnder(keyOf(record.uri), keyOf(Uri.file(old)))) {
          continue;
        }
        if (record.doc?.isDirty) {
          kept.push(record.tab.label);
          continue;
        }
        const wasActive = record.tab.isActive;
        const target = same ? path.resolve(to) : path.join(path.resolve(to), path.relative(old, file));
        if (await closeRecord(record, { force: true })) {
          try {
            await showTextDocument(Uri.file(target), { preserveFocus: !wasActive });
          } catch (error) {
            runtime.log(`not reopening the renamed file ${target}: ${(error as Error).message}`);
          }
        }
      }
      return kept;
    },
    // Windows will not rename or delete a folder while a handle is open on a folder inside it, and each tab watches its
    // own folder. The Explorer lets go of the watchers on and under a path before it renames or deletes it.
    pauseWatchers(target: string): void {
      const base = keyOf(Uri.file(path.resolve(target)));
      for (const record of records.values()) {
        if (record.watcher && record.uri.scheme === "file" && (keyOf(record.uri) === base || isUnder(keyOf(record.uri), base))) {
          clearTimeout(record.reloadTimer);
          record.watcher.close();
          record.watcher = undefined;
        }
      }
    },
    // Watches again every tab that lost its watcher.
    resumeWatchers(): void {
      for (const record of records.values()) {
        watchFile(record);
      }
    },
    // Names of the documents in tabs that have unsaved changes (asked before the window closes or the app quits).
    dirtyNames: () => [...records.values()].filter((record) => record.doc?.isDirty).map((record) => record.tab.label),
    // Saves them all; false when one was not saved (a cancelled dialog or a failed write).
    async saveAll(): Promise<boolean> {
      for (const record of [...records.values()]) {
        if (record.doc?.isDirty && !(await save(record.doc))) {
          return false;
        }
      }
      return true;
    },
    // Reads the files of the restored tabs (call once, after the tabs are loaded).
    loadRestored,
    // Not part of the vscode API: tests.
    recordCount: () => records.size,
    dispose(): void {
      clearInterval(sweep);
      activeSubscription.dispose();
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
      for (const record of records.values()) {
        clearTimeout(record.reloadTimer);
        record.watcher?.close();
      }
      for (const emitter of [openEmitter, closeEmitter, changeEmitter, saveEmitter, activeEmitter, selectionEmitter, visibleRangesEmitter, visibleEditorsEmitter]) {
        emitter.dispose();
      }
    }
  };
}

export { KIND_COMMAND, KIND_KEYBOARD, KIND_MOUSE };
