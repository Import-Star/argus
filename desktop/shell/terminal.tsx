// The terminal panel under the editor area: one xterm.js terminal per terminal of the extension host, a list to switch
// between them, new/kill/clear/maximise/close buttons and a drag handle for the height. The process runs in the main
// process (node-pty); this page only draws it and sends keystrokes and its size. Host to page: terminal.open, focus,
// close; main to page: data, exit. Page to main: input, resize, focused, panelState; page to host: viewState (sent
// from main.tsx), closeRequest. Licences: xterm.js and its addons (MIT).
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "preact/hooks";
import { chordMatches, terminalKeepsKey } from "../shared/keybinding.ts";
import { sendEvent } from "./bridge.ts";
import { shellActions } from "./actions.ts";
import { Codicon } from "./icons.tsx";
import { changed, DEFAULT_TERMINAL_HEIGHT, removePanel, state, subscribe } from "./store.ts";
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
    if (params.active || !terminalExists(state.terminalActive)) {
      state.terminalActive = params.id;
    }
  } else if (params.active) {
    // A terminal the extension shows: the panel opens on it and it takes the keyboard.
    state.terminalActive = params.id;
    state.terminalOpen = true;
    terminals.get(params.id)!.wantFocus = true;
  } else if (!terminalExists(state.terminalActive)) {
    state.terminalActive = params.id;
  }
  changed();
}

const terminalExists = (id: string): boolean => state.panels.some((panel) => panel.kind === "terminal" && panel.id === id);

function dispose(id: string): void {
  const entry = terminals.get(id);
  if (entry) {
    entry.observer?.disconnect();
    entry.term.dispose();
    terminals.delete(id);
  }
}

// A terminal goes; the one that takes its place in the panel gets the keyboard (as in VS Code) when the panel is shown.
function removeAndRefocus(id: string): void {
  const wasActive = state.terminalActive === id;
  removePanel(id);
  if (wasActive && state.terminalOpen && state.terminalActive) {
    focusActive();
    changed();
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
      if (terminalExists(params.id)) {
        state.terminalActive = params.id;
        state.terminalOpen = true;
      }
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
        removeAndRefocus(params.id);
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
      removeAndRefocus(params.id);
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

// ---- the panel -----------------------------------------------------------------------------------------------------

const MIN_HEIGHT = 80;
const terminalPanels = (): PanelState[] => state.panels.filter((panel) => panel.kind === "terminal");

// What shell.init says about the panel (saved with the window's workspace state).
export function initTerminalPanel(saved: unknown): void {
  const value = saved as { open?: unknown; height?: unknown } | undefined;
  if (value && typeof value === "object") {
    state.terminalHeight = typeof value.height === "number" && value.height >= MIN_HEIGHT ? Math.min(value.height, 4000) : DEFAULT_TERMINAL_HEIGHT;
    state.terminalOpen = value.open === true;
  }
  lastSaved = JSON.stringify({ open: state.terminalOpen, height: state.terminalHeight });
}

let lastSaved = "";
// Panel open/height are kept per window (not the terminals: shells are not restored, as in VS Code).
// A drag of the sash changes the height on every mouse move: only the value it settles on is sent.
let saveTimer: ReturnType<typeof setTimeout> | undefined;
subscribe(() => {
  const next = JSON.stringify({ open: state.terminalOpen, height: state.terminalHeight });
  if (lastSaved && next !== lastSaved) {
    lastSaved = next;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => sendEvent("terminalPanel.state", { open: state.terminalOpen, height: state.terminalHeight }), 300);
  }
});

function newTerminal(): void {
  sendEvent("command.run", { command: "argus.desktop.newTerminal", args: [] });
}

function focusActive(): void {
  const entry = terminals.get(state.terminalActive);
  if (entry) {
    entry.wantFocus = true;
  }
}

// Ctrl+` and View > Terminal: show the panel (a first terminal is started when there is none) or hide it.
export function toggleTerminalPanel(): void {
  if (state.terminalOpen) {
    state.terminalOpen = false;
    state.terminalMaximized = false;
    changed();
    return;
  }
  state.terminalOpen = true;
  if (terminalPanels().length === 0) {
    newTerminal();
  } else {
    if (!terminalExists(state.terminalActive)) {
      state.terminalActive = terminalPanels()[0].id;
    }
    focusActive();
  }
  changed();
}

export function killActiveTerminal(): void {
  if (terminalExists(state.terminalActive)) {
    requestTerminalClose(state.terminalActive);
  }
}

export function clearActiveTerminal(): void {
  terminals.get(state.terminalActive)?.term.clear();
}

export function toggleTerminalMaximized(): void {
  if (!state.terminalOpen) {
    return;
  }
  state.terminalMaximized = !state.terminalMaximized;
  changed();
}

function selectTerminal(id: string): void {
  state.terminalActive = id;
  focusActive();
  changed();
}

shellActions.set("argus.desktop.toggleTerminal", toggleTerminalPanel);
shellActions.set("argus.desktop.killTerminal", killActiveTerminal);
shellActions.set("argus.desktop.clearTerminal", clearActiveTerminal);
shellActions.set("argus.desktop.maximizeTerminal", toggleTerminalMaximized);

function clampHeight(value: number): number {
  const room = Math.max(MIN_HEIGHT, window.innerHeight - 160);
  return Math.round(Math.min(Math.max(value, MIN_HEIGHT), room));
}

function Sash() {
  const drag = (event: MouseEvent) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = state.terminalHeight;
    // Listeners on the window, not pointer capture: the drag goes on over the editor's iframes too.
    document.body.classList.add("sash-dragging");
    const move = (next: MouseEvent) => {
      state.terminalHeight = clampHeight(startHeight + (startY - next.clientY));
      changed();
    };
    const up = () => {
      document.body.classList.remove("sash-dragging");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      state.terminalHeight = clampHeight(state.terminalHeight + (event.key === "ArrowUp" ? 24 : -24));
      changed();
    }
  };
  return <div class="terminal-sash" role="separator" aria-orientation="horizontal" aria-label="Resize terminal panel" tabIndex={0} onMouseDown={drag} onKeyDown={key} />;
}

// The whole panel (always rendered once there is a terminal so the xterm instances keep their DOM; hidden with CSS).
export function TerminalPanel() {
  const list = terminalPanels();
  if (list.length === 0 && !state.terminalOpen) {
    return null;
  }
  const open = state.terminalOpen;
  const style = open && !state.terminalMaximized ? { height: `${state.terminalHeight}px` } : undefined;
  return (
    <section class={`terminal-panel${open ? "" : " hidden"}${state.terminalMaximized ? " maximized" : ""}`} style={style} aria-label="Terminal panel" data-terminal-panel>
      {state.terminalMaximized ? null : <Sash />}
      <div class="terminal-header">
        <div class="terminal-list" role="tablist" aria-label="Terminals">
          {list.map((panel) => (
            <div
              key={panel.id}
              class={`terminal-tab${state.terminalActive === panel.id ? " active" : ""}${panel.exited ? " exited" : ""}`}
              role="tab"
              aria-selected={state.terminalActive === panel.id}
              tabIndex={0}
              data-terminal-tab={panel.id}
              title={panel.title}
              onClick={() => selectTerminal(panel.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  selectTerminal(panel.id);
                }
              }}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  requestTerminalClose(panel.id);
                }
              }}
            >
              <Codicon id="terminal" />
              <span class="label">{panel.title}</span>
            </div>
          ))}
        </div>
        <div class="terminal-actions">
          <button class="icon-button" title="New Terminal (Ctrl+Shift+`)" aria-label="New Terminal" data-terminal-action="new" onClick={newTerminal}><Codicon id="add" /></button>
          <button class="icon-button" title="Clear Terminal" aria-label="Clear Terminal" data-terminal-action="clear" onClick={clearActiveTerminal}><Codicon id="clear-all" /></button>
          <button class="icon-button" title="Kill Terminal" aria-label="Kill Terminal" data-terminal-action="kill" onClick={killActiveTerminal}><Codicon id="trash" /></button>
          <button class="icon-button" title={state.terminalMaximized ? "Restore Panel Size" : "Maximize Panel Size"} aria-label={state.terminalMaximized ? "Restore Panel Size" : "Maximize Panel Size"} data-terminal-action="maximize" onClick={toggleTerminalMaximized}><Codicon id={state.terminalMaximized ? "chevron-down" : "chevron-up"} /></button>
          <button class="icon-button" title="Close Panel" aria-label="Close Panel" data-terminal-action="close" onClick={toggleTerminalPanel}><Codicon id="close" /></button>
        </div>
      </div>
      <div class="terminal-body">
        {list.length === 0 ? (
          <div class="terminal-empty">
            <span>No terminal is open.</span>
            <button onClick={newTerminal}>New Terminal</button>
          </div>
        ) : null}
        {list.map((panel) => (
          <TerminalPane key={panel.id} panel={panel} visible={open && state.terminalActive === panel.id} />
        ))}
      </div>
    </section>
  );
}
