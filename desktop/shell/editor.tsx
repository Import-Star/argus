// Text editor tabs: one CodeMirror 6 view per open document. The extension host owns the document (text, version,
// dirty state); this page shows it and reports what the person does (edits, selection, visible lines, save and
// close requests). Host to page: editor.open, reset, edit, saved, select, focus, close. Page to host: editor.change,
// selection, visible, viewState (sent from main.tsx), saveRequest, closeRequest. Licences: CodeMirror (MIT).
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { yaml } from "@codemirror/lang-yaml";
import { bracketMatching, defaultHighlightStyle, HighlightStyle, indentOnInput, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { shell as shellMode } from "@codemirror/legacy-modes/mode/shell";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorSelection, EditorState } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useRef } from "preact/hooks";
import { sendEvent } from "./bridge.ts";
import { activatePanel, changed, focusKey, removePanel, state } from "./store.ts";
import type { PanelState } from "./store.ts";

// Changes the host made (or the page made on the host's word): they are not reported back.
const fromHost = Annotation.define<boolean>();

interface Ed {
  id: string;
  view: EditorView | undefined;
  // The host's version of the document this page's text corresponds to.
  version: number;
  languageId: string;
  readOnly: boolean;
  theme: "dark" | "light";
  themeSlot: Compartment;
  wantFocus: boolean;
  lastVisible: string;
  visibleTimer: ReturnType<typeof setTimeout> | undefined;
}

const editors = new Map<string, Ed>();

export const isEditorPanel = (panel: PanelState | undefined): panel is PanelState => panel?.kind === "editor";

function languageExtension(languageId: string): Extension {
  switch (languageId) {
    case "markdown":
      return markdown();
    case "json":
    case "jsonc":
      return json();
    case "typescript":
      return javascript({ typescript: true });
    case "typescriptreact":
      return javascript({ typescript: true, jsx: true });
    case "javascript":
      return javascript();
    case "javascriptreact":
      return javascript({ jsx: true });
    case "yaml":
      return yaml();
    case "python":
      return python();
    case "shellscript":
      return StreamLanguage.define(shellMode);
    default:
      return [];
  }
}

// Colours for the code, picked for the two themes; everything else comes from the --vscode-* variables.
function highlight(kind: "dark" | "light"): Extension {
  const c =
    kind === "dark"
      ? { keyword: "#569cd6", string: "#ce9178", number: "#b5cea8", comment: "#6a9955", type: "#4ec9b0", fn: "#dcdcaa", prop: "#9cdcfe", heading: "#569cd6", link: "#4daafc", meta: "#c586c0" }
      : { keyword: "#0000ff", string: "#a31515", number: "#098658", comment: "#008000", type: "#267f99", fn: "#795e26", prop: "#001080", heading: "#800000", link: "#005fb8", meta: "#af00db" };
  return syntaxHighlighting(
    HighlightStyle.define([
      { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: c.keyword },
      { tag: [tags.controlKeyword, tags.moduleKeyword], color: c.meta },
      { tag: [tags.string, tags.special(tags.string), tags.regexp], color: c.string },
      { tag: [tags.number, tags.bool, tags.null, tags.atom], color: c.number },
      { tag: [tags.comment, tags.lineComment, tags.blockComment], color: c.comment, fontStyle: "italic" },
      { tag: [tags.typeName, tags.className, tags.namespace], color: c.type },
      { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: c.fn },
      { tag: [tags.propertyName, tags.attributeName, tags.definition(tags.variableName)], color: c.prop },
      { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3], color: c.heading, fontWeight: "bold" },
      { tag: [tags.link, tags.url], color: c.link, textDecoration: "underline" },
      { tag: tags.emphasis, fontStyle: "italic" },
      { tag: tags.strong, fontWeight: "bold" },
      { tag: [tags.meta, tags.processingInstruction], color: c.meta }
    ])
  );
}

// Fallback so every token gets a style even where the tags above don't reach.
const fallbackHighlight = syntaxHighlighting(defaultHighlightStyle, { fallback: true });

const baseTheme = EditorView.theme({
  "&": { height: "100%", color: "var(--vscode-editor-foreground)", backgroundColor: "var(--vscode-editor-background)", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "var(--vscode-editor-font-family)", lineHeight: "1.5", overflow: "auto" },
  ".cm-content": { caretColor: "var(--vscode-editor-foreground)", padding: "4px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--vscode-editor-foreground)" },
  ".cm-gutters": { backgroundColor: "var(--vscode-editor-background)", color: "var(--vscode-descriptionForeground)", border: "none" },
  ".cm-activeLine": { backgroundColor: "var(--vscode-list-hoverBackground)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--vscode-list-hoverBackground)", color: "var(--vscode-editor-foreground)" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--vscode-list-activeSelectionBackground)" },
  ".cm-selectionMatch": { backgroundColor: "var(--vscode-list-hoverBackground)" },
  ".cm-panels": { backgroundColor: "var(--vscode-editorWidget-background)", color: "var(--vscode-foreground)", borderColor: "var(--vscode-widget-border)" },
  ".cm-panel input, .cm-panel button": { backgroundColor: "var(--vscode-input-background)", color: "var(--vscode-input-foreground)", border: "1px solid var(--vscode-input-border)", font: "inherit" },
  ".cm-searchMatch": { backgroundColor: "var(--vscode-list-hoverBackground)", outline: "1px solid var(--vscode-focusBorder)" },
  ".cm-matchingBracket": { backgroundColor: "var(--vscode-list-hoverBackground)", outline: "1px solid var(--vscode-widget-border)" }
});

const themeFor = (kind: "dark" | "light"): Extension => [EditorView.darkTheme.of(kind === "dark"), highlight(kind), fallbackHighlight];

const pos = (doc: EditorState["doc"], offset: number) => {
  const line = doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
};

const offsetOf = (doc: EditorState["doc"], position: { line: number; character: number }) => {
  if (position.line >= doc.lines) {
    return doc.length;
  }
  const line = doc.line(Math.max(position.line, 0) + 1);
  return Math.min(line.from + Math.max(position.character, 0), line.to);
};

function reportVisible(ed: Ed): void {
  clearTimeout(ed.visibleTimer);
  ed.visibleTimer = setTimeout(() => {
    const view = ed.view;
    if (!view || !view.dom.isConnected) {
      return;
    }
    const ranges = view.visibleRanges.map((range) => ({ start: view.state.doc.lineAt(range.from).number - 1, end: view.state.doc.lineAt(range.to).number - 1 }));
    const merged = ranges.length ? [{ start: ranges[0].start, end: ranges[ranges.length - 1].end }] : [];
    const key = JSON.stringify(merged);
    if (key !== ed.lastVisible) {
      ed.lastVisible = key;
      sendEvent("editor.visible", { id: ed.id, ranges: merged });
    }
  }, 150);
}

function setPanelDirty(id: string, dirty: boolean): void {
  const panel = state.panels.find((entry) => entry.id === id);
  if (panel && Boolean(panel.dirty) !== dirty) {
    state.panels = state.panels.map((entry) => (entry.id === id ? { ...entry, dirty } : entry));
    changed();
  }
}

function createView(ed: Ed, text: string, selections: Array<{ anchor: { line: number; character: number }; active: { line: number; character: number } }>): void {
  const doc = EditorState.create({ doc: text }).doc;
  const ranges = selections.length ? selections.map((s) => EditorSelection.range(offsetOf(doc, s.anchor), offsetOf(doc, s.active))) : [EditorSelection.cursor(0)];
  const stateOf = EditorState.create({
    doc: text,
    selection: EditorSelection.create(ranges),
    extensions: [
      lineNumbers(),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
      EditorState.readOnly.of(ed.readOnly),
      languageExtension(ed.languageId),
      baseTheme,
      ed.themeSlot.of(themeFor(ed.theme)),
      EditorView.updateListener.of((update) => {
        const transactions = update.transactions.filter((transaction) => !transaction.annotation(fromHost));
        if (update.docChanged && transactions.length > 0) {
          for (const transaction of transactions) {
            if (!transaction.docChanged) {
              continue;
            }
            const edits: Array<{ from: { line: number; character: number }; to: { line: number; character: number }; text: string }> = [];
            transaction.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
              edits.push({ from: pos(transaction.startState.doc, fromA), to: pos(transaction.startState.doc, toA), text: inserted.sliceString(0, undefined, "\n") });
            });
            const reason = transaction.isUserEvent("undo") ? 1 : transaction.isUserEvent("redo") ? 2 : undefined;
            sendEvent("editor.change", { id: ed.id, base: ed.version, edits, reason });
            ed.version += 1;
          }
          setPanelDirty(ed.id, true);
        }
        if (update.selectionSet && transactions.length > 0) {
          const kind = update.transactions.some((transaction) => transaction.isUserEvent("select.pointer")) ? 2 : 1;
          sendEvent("editor.selection", { id: ed.id, kind, selections: update.state.selection.ranges.map((range) => ({ anchor: pos(update.state.doc, range.anchor), active: pos(update.state.doc, range.head) })) });
        }
        if (update.viewportChanged || update.geometryChanged || update.docChanged) {
          reportVisible(ed);
        }
      }),
      EditorView.domEventHandlers({
        scroll: () => {
          reportVisible(ed);
        }
      })
    ]
  });
  ed.view = new EditorView({ state: stateOf });
}

// Replaces the whole text with what the host says (a reload from disk, or the host's copy winning).
function resetText(ed: Ed, text: string, version: number): void {
  ed.version = version;
  const view = ed.view;
  if (!view || view.state.doc.toString() === text) {
    return;
  }
  const head = Math.min(view.state.selection.main.head, text.length);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: head }, annotations: fromHost.of(true) });
}

// One-shot: the file an Explorer click is opening keeps the keyboard in the tree; every other editor takes it.
function takesFocus(uri: unknown): boolean {
  const keep = state.keepFocus;
  if (!keep) {
    return true;
  }
  if (typeof uri === "string" && (focusKey(uri) === keep.file || (keep.under && focusKey(uri).startsWith(keep.file + "/")))) {
    state.keepFocus = undefined;
    return Date.now() > keep.until;
  }
  if (Date.now() > keep.until) {
    state.keepFocus = undefined;
  }
  return true;
}

function openPanel(params: any): void {
  let ed = editors.get(params.id);
  if (!ed) {
    ed = { id: params.id, view: undefined, version: params.version ?? 0, languageId: params.languageId, readOnly: Boolean(params.readOnly), theme: state.theme, themeSlot: new Compartment(), wantFocus: false, lastVisible: "", visibleTimer: undefined };
    editors.set(params.id, ed);
  }
  if (!params.placeholder) {
    ed.languageId = params.languageId;
    ed.readOnly = Boolean(params.readOnly);
    if (!ed.view) {
      ed.version = params.version;
      createView(ed, params.text, params.selections ?? []);
    } else if (ed.version !== params.version) {
      resetText(ed, params.text, params.version);
    }
  }
  const entry: PanelState = { id: params.id, viewType: "argus.editor", title: params.title, retain: true, src: undefined, placeholder: Boolean(params.placeholder), kind: "editor", dirty: Boolean(params.dirty), uri: typeof params.uri === "string" ? params.uri : undefined };
  const existing = state.panels.some((panel) => panel.id === params.id);
  state.panels = existing ? state.panels.map((panel) => (panel.id === params.id ? entry : panel)) : [...state.panels, entry];
  if (params.replay) {
    if (params.active) {
      state.active = params.id;
    }
  } else if (!params.preserveFocus || !state.panels.some((panel) => panel.id === state.active)) {
    state.active = params.id;
    state.terminalMaximized = false;
    state.welcomePinned = false;
    ed.wantFocus = takesFocus(params.uri ?? state.panels.find((panel) => panel.id === params.id)?.uri);
  }
  changed();
}

// Events from the extension host. Returns false for names that are not the editor's.
export function handleEditorEvent(name: string, params: any): boolean {
  switch (name) {
    case "editor.open":
      openPanel(params);
      return true;
    case "editor.reset": {
      const ed = editors.get(params.id);
      if (ed) {
        resetText(ed, params.text, params.version);
        setPanelDirty(params.id, Boolean(params.dirty));
      }
      return true;
    }
    case "editor.edit": {
      const ed = editors.get(params.id);
      const view = ed?.view;
      if (ed && view) {
        const doc = view.state.doc;
        view.dispatch({ changes: params.edits.map((edit: any) => ({ from: offsetOf(doc, edit.from), to: offsetOf(doc, edit.to), insert: edit.text })), annotations: fromHost.of(true) });
        ed.version = params.version;
        setPanelDirty(params.id, Boolean(params.dirty));
      }
      return true;
    }
    case "editor.dirty": {
      const ed = editors.get(params.id);
      // Only while the page has made no edit since the one the host is talking about.
      if (ed && ed.version === params.version) {
        setPanelDirty(params.id, Boolean(params.dirty));
      }
      return true;
    }
    case "editor.saved": {
      const ed = editors.get(params.id);
      // Edits made while the save was running keep the tab dirty.
      if (ed && ed.version === params.version) {
        setPanelDirty(params.id, false);
      }
      return true;
    }
    case "editor.select": {
      const view = editors.get(params.id)?.view;
      if (view) {
        const doc = view.state.doc;
        const spec: Parameters<EditorView["dispatch"]>[0] = { annotations: fromHost.of(true) };
        if (params.selections) {
          spec.selection = EditorSelection.create(params.selections.map((s: any) => EditorSelection.range(offsetOf(doc, s.anchor), offsetOf(doc, s.active))));
        }
        if (params.reveal) {
          spec.effects = EditorView.scrollIntoView(EditorSelection.range(offsetOf(doc, params.reveal.start), offsetOf(doc, params.reveal.end)), { y: "center" });
        }
        view.dispatch(spec);
      }
      return true;
    }
    case "editor.focus": {
      const ed = editors.get(params.id);
      if (ed) {
        ed.wantFocus = takesFocus(params.uri ?? state.panels.find((panel) => panel.id === params.id)?.uri);
      }
      activatePanel(params.id);
      changed();
      return true;
    }
    case "editor.close": {
      const ed = editors.get(params.id);
      if (ed) {
        clearTimeout(ed.visibleTimer);
        ed.view?.destroy();
        editors.delete(params.id);
      }
      removePanel(params.id);
      return true;
    }
    default:
      return false;
  }
}

// The tab strip's close button, middle click and Ctrl/Cmd+W: the host decides (it asks about unsaved changes).
export function requestClose(id: string): void {
  sendEvent("editor.closeRequest", { id });
}

export function requestSave(id: string): void {
  sendEvent("editor.saveRequest", { id });
}

export function EditorPane({ panel, visible }: { panel: PanelState; visible: boolean }) {
  const holder = useRef<HTMLDivElement>(null);
  const ed = editors.get(panel.id);
  useEffect(() => {
    const view = ed?.view;
    const parent = holder.current;
    if (!ed || !view || !parent) {
      return;
    }
    if (view.dom.parentElement !== parent) {
      parent.appendChild(view.dom);
    }
    if (ed.theme !== state.theme) {
      ed.theme = state.theme;
      view.dispatch({ effects: ed.themeSlot.reconfigure(themeFor(state.theme)) });
    }
    if (visible) {
      view.requestMeasure();
      reportVisible(ed);
      if (ed.wantFocus) {
        ed.wantFocus = false;
        view.focus();
      }
    }
  });
  return (
    <div class={`editor-pane${visible ? "" : " hidden"}`} data-editor={panel.id} ref={holder}>
      {panel.placeholder || !ed?.view ? <div class="empty">Opening {panel.title}...</div> : null}
    </div>
  );
}
