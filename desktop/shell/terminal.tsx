// Terminal tabs: one xterm.js terminal per terminal of the extension host. The process runs in the main process
// (node-pty); this page only draws it and sends keystrokes and its size. Host to page: terminal.open, focus,
// close; main to page: data, exit. Page to main: input, resize, focused; page to host: viewState (sent from
// main.tsx), closeRequest. Licences: xterm.js and its addons (MIT).
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "preact/hooks";
import { chordMatches, terminalKeepsKey } from "../shared/keybinding.ts";
import { sendEvent } from "./bridge.ts";
import { activatePanel, changed, removePanel, state } from "./store.ts";
import type { PanelState } from "./store.ts";

interface Term {
  id: string;
  term: Terminal;
  fit: FitAddon;
  holder: HTMLDivElement | undefined;
  observer: ResizeObserver | undefined;
  wantFocus: boolean;
  theme: "dark" | "light";
}

const terminals = new Map<string, Term>();

export function themeOf(kind: "dark" | "light") {
  return kind === "light"
    ? { background: "#ffffff", foreground: "#3b3b3b", cursor: "#3b3b3b", cursorAccent: "#ffffff", selectionBackground: "#add6ff" }
    : { background: "#1f1f1f", foreground: "#cccccc", cursor: "#cccccc", cursorAccent: "#1f1f1f", selectionBackground: "#264f78" };
}

// The page with the terminal focused: the shell program gets most keys (see terminalKeepsKey).
export const terminalHasFocus = (): boolean => Boolean(document.activeElement?.closest?.(".terminal-pane"));

function create(id: string, buffer: string): Term {
  const term = new Terminal({ fontFamily: "Cascadia Code, Menlo, Monaco, Consolas, monospace", fontSize: 13, cursorBlink: true, scrollback: 5000, allowProposedApi: false, theme: themeOf(state.theme) });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_event, uri) => sendEvent("shell.openUrl", { url: uri })));
  const entry: Term = { id, term, fit, holder: undefined, observer: undefined, wantFocus: false, theme: state.theme };
  term.onData((data) => sendEvent("terminal.input", { id, data }));
  term.onResize(({ cols, rows }) => sendEvent("terminal.resize", { id, cols, rows }));
  term.textarea?.addEventListener("focus", () => sendEvent("terminal.focused", { focused: true }));
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") {
      return true;
    }
    const key = event.key.toLowerCase();
    const mac = state.platform === "darwin";
    const copy = mac ? event.metaKey && key === "c" : event.ctrlKey && key === "c" && (event.shiftKey || state.platform === "win32") && term.hasSelection();
    if (copy && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection());
      return false;
    }
    const paste = mac ? event.metaKey && key === "v" : event.ctrlKey && key === "v" && event.shiftKey;
    if (paste) {
      void navigator.clipboard.readText().then((text) => term.paste(text)).catch(() => {});
      return false;
    }
    // The app's own shortcuts that a shell has no use for: the page handles them, xterm must not type them.
    const app = state.keybindings.find((binding) => chordMatches(binding.chord, event));
    return !(app && !terminalKeepsKey(app.chord, state.platform));
  });
  if (buffer) {
    term.write(buffer);
  }
  terminals.set(id, entry);
  return entry;
}

function mount(entry: Term, holder: HTMLDivElement): void {
  if (entry.holder === holder) {
    return;
  }
  entry.observer?.disconnect();
  entry.holder = holder;
  if (!entry.term.element) {
    entry.term.open(holder);
  } else if (entry.term.element.parentElement !== holder) {
    holder.appendChild(entry.term.element);
  }
  entry.term.textarea?.addEventListener("focus", () => sendEvent("terminal.focused", { focused: true }));
  entry.term.textarea?.addEventListener("blur", () => sendEvent("terminal.focused", { focused: false }));
  entry.observer = new ResizeObserver(() => refit(entry));
  entry.observer.observe(holder);
}

function refit(entry: Term): void {
  const holder = entry.holder;
  if (holder && holder.clientWidth > 0 && holder.clientHeight > 0) {
    try {
      entry.fit.fit();
    } catch {
      // Not laid out yet.
    }
  }
}

function openPanel(params: any): void {
  if (!terminals.has(params.id)) {
    create(params.id, params.buffer ?? "");
  }
  const entry: PanelState = { id: params.id, viewType: "argus.terminal", title: params.title, retain: true, src: undefined, kind: "terminal" };
  const existing = state.panels.some((panel) => panel.id === params.id);
  state.panels = existing ? state.panels.map((panel) => (panel.id === params.id ? { ...entry, exited: panel.exited } : panel)) : [...state.panels, entry];
  if (params.replay) {
    if (params.active) {
      state.active = params.id;
    }
  } else if (params.active) {
    state.welcomePinned = false;
    state.active = params.id;
    terminals.get(params.id)!.wantFocus = true;
  }
  changed();
}

function dispose(id: string): void {
  const entry = terminals.get(id);
  if (entry) {
    entry.observer?.disconnect();
    entry.term.dispose();
    terminals.delete(id);
  }
}

// Events from the extension host and main. Returns false for names that are not the terminals'.
export function handleTerminalEvent(name: string, params: any): boolean {
  switch (name) {
    case "terminal.open":
      openPanel(params);
      return true;
    case "terminal.data":
      terminals.get(params.id)?.term.write(params.data);
      return true;
    case "terminal.focus": {
      const entry = terminals.get(params.id);
      if (entry) {
        entry.wantFocus = true;
      }
      activatePanel(params.id);
      changed();
      return true;
    }
    case "terminal.exit": {
      const entry = terminals.get(params.id);
      if (!entry) {
        return true;
      }
      if (params.code === 0) {
        dispose(params.id);
        removePanel(params.id);
      } else {
        // A failed process keeps its tab so the output (and why it stopped) can be read; closing it is the person's.
        entry.term.write(params.notice ?? "");
        state.panels = state.panels.map((panel) => (panel.id === params.id ? { ...panel, exited: true } : panel));
        changed();
      }
      return true;
    }
    case "terminal.close":
      dispose(params.id);
      removePanel(params.id);
      return true;
    default:
      return false;
  }
}

// The tab strip's close button: the host ends the process and answers with terminal.close. A terminal whose
// process has already ended is only a screen: it closes here.
export function requestTerminalClose(id: string): void {
  const panel = state.panels.find((entry) => entry.id === id);
  if (panel?.exited) {
    dispose(id);
    removePanel(id);
  } else {
    sendEvent("terminal.closeRequest", { id });
  }
}

export function TerminalPane({ panel, visible }: { panel: PanelState; visible: boolean }) {
  const holder = useRef<HTMLDivElement>(null);
  const entry = terminals.get(panel.id);
  useEffect(() => {
    const parent = holder.current;
    if (!entry || !parent) {
      return;
    }
    mount(entry, parent);
    if (entry.theme !== state.theme) {
      entry.theme = state.theme;
      entry.term.options.theme = themeOf(state.theme);
    }
    if (visible) {
      refit(entry);
      if (entry.wantFocus) {
        entry.wantFocus = false;
        entry.term.focus();
      }
    }
  });
  return <div class={`terminal-pane${visible ? "" : " hidden"}`} data-terminal={panel.id} ref={holder} />;
}
