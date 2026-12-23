// The Argus Desktop window page: a tab strip, one iframe per webview panel, toasts and a Logs tab.
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { chordMatches, terminalKeepsKey } from "../shared/keybinding.ts";
import { defaultTheme } from "../shared/theme.ts";
import { menuEntries, splitMenu } from "../shared/menus.ts";
import type { MenuEntry } from "../shared/menus.ts";
import { evaluateWhen } from "../shared/whenClause.ts";
import { shellActions } from "./actions.ts";
import { bridge, sendEvent } from "./bridge.ts";
import { Codicon } from "./icons.tsx";
import { openMenu, PopupMenuView } from "./menu.tsx";
import { dismiss as dismissQuick, handleQuickEvent, QuickInput, runKeybindingCommand } from "./quickinput.tsx";
import { StatusBar } from "./statusbar.tsx";
import { handleTreeEvent, initSidebar, setSidebarVisible, Sidebar } from "./views.tsx";
import type { Theme } from "../shared/theme.ts";
import { handleTerminalEvent, initTerminalPanel, requestTerminalClose, TerminalPanel, terminalHasFocus } from "./terminal.tsx";
import { handleExplorerEvent, initExplorer } from "./explorer.tsx";
import { handleQuickOpenEvent } from "./quickopen.tsx";
import { EditorPane, handleEditorEvent, requestClose, requestSave } from "./editor.tsx";
import { closeWelcome, handleFolderEvent, initFolders, StartScreen } from "./folders.tsx";
import { activatePanel, applyTheme, changed, contextLookup, getVersion, LOGS_TAB, removePanel, startPinned, state, subscribe, WELCOME_TAB } from "./store.ts";
import type { PanelState, Toast } from "./store.ts";


const frames = new Map<string, HTMLIFrameElement>();
const lastViewState = new Map<string, string>();
let toastId = 1;


const activate = activatePanel;

function addToast(toast: Omit<Toast, "id">): void {
  const entry: Toast = { ...toast, id: toastId++ };
  state.toasts = [...state.toasts, entry];
  changed();
  // A note without buttons goes away by itself.
  if (!entry.items.length) {
    setTimeout(() => dismissToast(entry.id, undefined), 8000);
  }
}

function dismissToast(id: number, handle: number | undefined): void {
  const toast = state.toasts.find((candidate) => candidate.id === id);
  if (!toast) {
    return;
  }
  state.toasts = state.toasts.filter((candidate) => candidate.id !== id);
  toast.respond?.(handle);
  changed();
}

function closePanel(id: string, tellHost: boolean): void {
  const panel = state.panels.find((entry) => entry.id === id);
  if (panel?.kind === "editor") {
    // The extension host decides (it asks about unsaved changes) and answers with editor.close.
    if (tellHost) {
      requestClose(id);
    } else {
      removePanel(id);
    }
    return;
  }
  if (panel?.kind === "terminal") {
    if (tellHost) {
      requestTerminalClose(id);
    } else {
      removePanel(id);
    }
    return;
  }
  if (!removePanel(id)) {
    return;
  }
  frames.delete(id);
  lastViewState.delete(id);
  if (tellHost) {
    sendEvent("webview.closed", { id });
  }
}

// Ctrl/Cmd+W: the Logs tab stays; a panel closes as if its close button was clicked (the extension sees onDidDispose).
function closeActiveTab(): void {
  if (state.active === WELCOME_TAB) {
    closeWelcome();
    return;
  }
  if (state.active !== LOGS_TAB) {
    closePanel(state.active, true);
  }
}
shellActions.set("argus.shell.closeTab", closeActiveTab);
shellActions.set("argus.shell.save", () => {
  const panel = state.panels.find((entry) => entry.id === state.active);
  if (panel?.kind === "editor") {
    requestSave(panel.id);
  }
});
shellActions.set("argus.shell.toggleSidebar", () => setSidebarVisible(!state.sidebarVisible));

// Shortcuts pressed while the page itself has the focus. When a webview frame has it, the main process catches
// the same keys first (before-input-event) and sends them as "shell.key".
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.menu) {
    state.menu = undefined;
    changed();
    return;
  }
  if (event.key === "Escape" && state.quick) {
    dismissQuick();
    return;
  }
  const hit = state.keybindings.find((binding) => chordMatches(binding.chord, event));
  if (hit && terminalHasFocus() && terminalKeepsKey(hit.chord, state.platform)) {
    return;
  }
  if (hit && evaluateWhen(hit.when, contextLookup())) {
    event.preventDefault();
    runKeybindingCommand(hit.command, hit.args);
  }
}, true);

function patchPanel(id: string, patch: Partial<PanelState>): void {
  state.panels = state.panels.map((panel) => (panel.id === id ? { ...panel, ...patch } : panel));
  changed();
}

function reportViewStates(): void {
  for (const panel of state.panels) {
    const visible = panel.kind === "terminal" ? state.terminalOpen && state.terminalActive === panel.id : state.active === panel.id;
    const key = `${visible}`;
    if (lastViewState.get(panel.id) !== key) {
      lastViewState.set(panel.id, key);
      sendEvent(panel.kind === "editor" ? "editor.viewState" : panel.kind === "terminal" ? "terminal.viewState" : "webview.viewState", { id: panel.id, active: visible, visible });
    }
  }
}

function postThemeToFrames(theme: Theme): void {
  for (const frame of frames.values()) {
    frame.contentWindow?.postMessage({ argusHost: true, kind: "theme", theme: theme.kind, vars: theme.vars }, "*");
  }
}

function onHostEvent(name: string, params: any): void {
  switch (name) {
    case "shell.init":
      applyTheme(params.theme);
      state.logs = { ...params.logs, ...state.logs };
      state.logChannel ??= Object.keys(state.logs)[0];
      state.contributes = params.contributes ?? {};
      state.keybindings = params.keybindings ?? [];
      state.platform = params.platform ?? state.platform;
      state.settings = params.settings ?? {};
      state.commands = params.commands ?? [];
      initFolders(params);
      initExplorer(params.explorer);
      initTerminalPanel(params.terminalPanel);
      initSidebar(params.sidebar);
      if (params.host?.kind === "failed") {
        addToast({ severity: "error", message: "Argus could not start.", detail: params.host.error, items: [] });
      }
      changed();
      break;
    case "theme.changed":
      applyTheme(params.theme);
      postThemeToFrames(params.theme);
      changed();
      break;
    case "shell.notice":
      addToast({ severity: params.severity, message: params.message, items: [] });
      break;
    case "webview.create": {
      // Sent again for a saved tab that is being restored, and when this page is rebuilt (replay): it may exist.
      const existing = state.panels.find((panel) => panel.id === params.id);
      const entry: PanelState = { id: params.id, viewType: params.viewType, title: params.title, retain: Boolean(params.options?.retainContextWhenHidden), src: existing?.src, placeholder: Boolean(params.placeholder) };
      state.panels = existing ? state.panels.map((panel) => (panel.id === params.id ? entry : panel)) : [...state.panels, entry];
      if (startPinned()) {
        // An empty window opens on the start screen; the board and any restored tabs open behind it.
      } else if (params.replay) {
        if (params.active) {
          state.active = params.id;
        }
      } else if (params.restored) {
        state.active = params.id;
      } else if (!params.preserveFocus || !state.panels.some((panel) => panel.id === state.active)) {
        // A panel opened with preserveFocus stays behind unless nothing else is open.
        state.active = params.id;
        state.terminalMaximized = false;
      }
      changed();
      break;
    }
    case "webview.html":
      patchPanel(params.id, { src: `argus-webview://${params.id}/?seq=${params.seq}` });
      break;
    case "webview.options":
      patchPanel(params.id, { retain: Boolean(params.options?.retainContextWhenHidden) });
      break;
    case "webview.title":
      patchPanel(params.id, { title: params.title });
      break;
    case "webview.reveal":
      // The start screen of an empty window stays in front for a moment after start-up (startPinned()) or until the user picks a tab.
      if (!startPinned()) {
        activate(params.id);
      }
      break;
    case "webview.postMessage":
      frames.get(params.id)?.contentWindow?.postMessage({ argusHost: true, kind: "message", message: params.message }, "*");
      break;
    case "webview.dispose":
      closePanel(params.id, false);
      break;
    case "shell.action":
      runKeybindingCommand(params.action);
      break;
    case "tab.focusIndex": {
      const target = state.panels.filter((panel) => panel.kind !== "terminal")[params.index];
      if (target) {
        activate(target.id);
      }
      break;
    }
    case "settings.changed":
      state.settings = params.settings ?? {};
      changed();
      break;
    case "commands.changed":
      state.commands = params.commands ?? [];
      break;
    case "context.set":
      state.contextKeys = { ...state.contextKeys, [params.key]: params.value };
      changed();
      break;
    case "statusbar.set":
      state.statusItems = { ...state.statusItems, [params.id]: params };
      changed();
      break;
    case "statusbar.dispose": {
      const { [params.id]: _gone, ...rest } = state.statusItems;
      state.statusItems = rest;
      changed();
      break;
    }
    case "progress.start":
      state.progress = [...state.progress, { id: params.id, kind: params.kind, viewId: params.viewId, title: params.title, cancellable: params.cancellable }];
      changed();
      break;
    case "progress.report":
      state.progress = state.progress.map((entry) =>
        entry.id === params.id
          ? { ...entry, message: params.message ?? entry.message, percent: typeof params.increment === "number" ? Math.min(100, (entry.percent ?? 0) + params.increment) : entry.percent }
          : entry
      );
      changed();
      break;
    case "progress.end":
      state.progress = state.progress.filter((entry) => entry.id !== params.id);
      changed();
      break;
    case "shell.key":
      if (evaluateWhen(params.when, contextLookup())) {
        runKeybindingCommand(params.command, params.args);
      }
      break;
    case "log.append":
      state.logs = { ...state.logs, [params.channel]: ((state.logs[params.channel] ?? "") + params.text).slice(-200_000) };
      state.logChannel ??= params.channel;
      changed();
      break;
    case "log.replace":
      state.logs = { ...state.logs, [params.channel]: params.text };
      state.logChannel ??= params.channel;
      changed();
      break;
    case "log.show":
      state.logChannel = params.channel;
      state.active = LOGS_TAB;
      state.welcomePinned = false;
      changed();
      break;
    default:
      if (!handleFolderEvent(name, params) && !handleEditorEvent(name, params) && !handleTerminalEvent(name, params) && !handleTreeEvent(name, params) && !handleQuickOpenEvent(name, params) && !handleExplorerEvent(name, params)) {
        handleQuickEvent(name, params);
      }
      break;
  }
}

bridge.onMessage((message) => {
  if (message.kind === "event") {
    onHostEvent(message.name, message.params);
  } else if (message.kind === "request" && message.method === "ui.showMessage") {
    const params = message.params;
    addToast({
      severity: params.severity,
      message: params.message,
      detail: params.detail,
      items: params.items,
      respond: (handle) => bridge.send({ kind: "response", id: message.id, result: handle })
    });
  } else if (message.kind === "request") {
    bridge.send({ kind: "response", id: message.id, result: undefined });
  }
});

// What the iframes say. Which panel it is comes from the frame that sent it, not from what the message claims.
window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.argusWebview !== true) {
    return;
  }
  const id = [...frames.entries()].find(([, frame]) => frame.contentWindow === event.source)?.[0];
  if (!id) {
    return;
  }
  if (data.kind === "message") {
    sendEvent("webview.message", { id, message: data.message });
  } else if (data.kind === "loaded") {
    sendEvent("webview.loaded", { id, seq: data.seq });
  } else if (data.kind === "state") {
    sendEvent("webview.state", { id, state: data.state });
  } else if (data.kind === "contextmenu") {
    showWebviewMenu(id, data);
  }
});

const EDIT_PREFIX = "argus.shell.edit.";

// Cut/Copy/Paste/Select All: Electron has no default context menu, and a webview has none of its own.
function editEntries(where: { editable: boolean; selected: boolean }): MenuEntry[] {
  const entry = (action: string, title: string, order: number): MenuEntry => ({ command: EDIT_PREFIX + action, title, group: "9_edit", order });
  return [
    ...(where.editable && where.selected ? [entry("cut", "Cut", 1)] : []),
    ...(where.selected ? [entry("copy", "Copy", 2)] : []),
    ...(where.editable ? [entry("paste", "Paste", 3)] : []),
    entry("selectAll", "Select All", 4)
  ];
}

// Right-click in a webview: the webview/context menu entries whose `when` passes for the merged data-vscode-context
// (plus webviewId, the view type), then the editing items. A command gets that merged object as its argument.
function showWebviewMenu(id: string, data: { x: number; y: number; context: Record<string, unknown>; editable: boolean; selected: boolean }): void {
  const panel = state.panels.find((entry) => entry.id === id);
  const frame = frames.get(id);
  if (!panel || !frame) {
    return;
  }
  const context = data.context ?? {};
  const entries = menuEntries(state.contributes, "webview/context", contextLookup({ ...context, webviewId: panel.viewType }));
  const groups = splitMenu(entries, "inline").groups;
  if (!context.preventDefaultContextMenuItems) {
    groups.push(editEntries(data));
  }
  const box = frame.getBoundingClientRect();
  openMenu(box.left + data.x, box.top + data.y, groups, (entry) => {
    if (entry.command.startsWith(EDIT_PREFIX)) {
      frame.contentWindow?.focus();
      sendEvent("shell.edit", { action: entry.command.slice(EDIT_PREFIX.length) });
    } else {
      sendEvent("command.run", { command: entry.command, args: [{ ...context }] });
    }
  });
}

// Right-click in the page itself (a text field, or selected text): the same editing items.
document.addEventListener("contextmenu", (event) => {
  if (event.defaultPrevented) {
    return;
  }
  const target = event.target as HTMLElement | null;
  const editable = Boolean(target?.matches?.("input, textarea, [contenteditable=''], [contenteditable='true']"));
  const field = target as HTMLInputElement | null;
  const selected = String(window.getSelection() ?? "").length > 0 || Boolean(editable && typeof field?.selectionStart === "number" && field.selectionStart !== field.selectionEnd);
  event.preventDefault();
  if (editable || selected) {
    openMenu(event.clientX, event.clientY, [editEntries({ editable, selected })], (entry) => sendEvent("shell.edit", { action: entry.command.slice(EDIT_PREFIX.length) }));
  }
});

function Frame({ panel, visible }: { panel: PanelState; visible: boolean }) {
  if (!panel.src || (!visible && !panel.retain)) {
    return null;
  }
  return (
    <iframe
      class={`frame${visible ? "" : " hidden"}`}
      key={panel.src}
      src={panel.src}
      title={panel.title}
      data-panel={panel.id}
      allow="clipboard-read; clipboard-write"
      ref={(element) => {
        if (element) {
          frames.set(panel.id, element);
        } else if (frames.get(panel.id)?.isConnected === false) {
          frames.delete(panel.id);
        }
      }}
    />
  );
}

function Logs({ visible }: { visible: boolean }) {
  const channels = Object.keys(state.logs);
  const channel = state.logChannel && state.logs[state.logChannel] !== undefined ? state.logChannel : channels[0];
  return (
    <div class={`logs${visible ? "" : " hidden"}`}>
      <div class="logs-bar">
        <select value={channel} onChange={(event) => { state.logChannel = (event.currentTarget as HTMLSelectElement).value; changed(); }}>
          {channels.map((name) => (
            <option value={name}>{name}</option>
          ))}
        </select>
      </div>
      <pre ref={(element) => { if (element) element.scrollTop = element.scrollHeight; }}>{channel ? state.logs[channel] : "No log output yet."}</pre>
    </div>
  );
}

function ToastView({ toast }: { toast: Toast }) {
  return (
    <div class={`toast ${toast.severity}`} role="alert">
      <div class="row">
        <div class="message">{toast.message}</div>
        <button class="dismiss" title="Dismiss" onClick={() => dismissToast(toast.id, undefined)}>x</button>
      </div>
      {toast.detail ? <div class="detail">{toast.detail}</div> : null}
      {toast.items.length ? (
        <div class="actions">
          {toast.items.map((item) => (
            <button onClick={() => dismissToast(toast.id, item.handle)}>{item.title}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function App() {
  const [, setVersion] = useState(getVersion());
  useEffect(() => subscribe(() => setVersion(getVersion())), []);
  useEffect(reportViewStates);
  const logsActive = state.active === LOGS_TAB;
  const welcomeActive = state.welcomeOpen && state.active === WELCOME_TAB;
  return (
    <div class="app">
      <div class="main">
      <Sidebar />
      <div class={`workspace${state.terminalOpen && state.terminalMaximized ? " terminal-maximized" : ""}`}>
      <div class="tabs" role="tablist">
        {state.welcomeOpen ? (
          <div class={`tab${welcomeActive ? " active" : ""}`} role="tab" data-panel-tab="welcome" onClick={() => { state.welcomePinned = false; activate(WELCOME_TAB); }}>
            <Codicon id="info" />
            <span class="label">Welcome</span>
            <button class="close" title="Close" onClick={(event) => { event.stopPropagation(); closeWelcome(); }}>x</button>
          </div>
        ) : null}
        {state.panels.filter((panel) => panel.kind !== "terminal").map((panel) => (
          <div
            class={`tab${state.active === panel.id ? " active" : ""}`}
            role="tab"
            data-panel-tab={panel.id}
            onClick={() => activate(panel.id)}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault();
                closePanel(panel.id, true);
              }
            }}
          >
            <span class="label">{panel.title}</span>
            <button class={`close${panel.dirty ? " dirty" : ""}`} title="Close" onClick={(event) => { event.stopPropagation(); closePanel(panel.id, true); }}>{panel.dirty ? "●" : "x"}</button>
          </div>
        ))}
        <div class="spacer" />
        <div class={`tab${logsActive ? " active" : ""}`} role="tab" onClick={() => activate(LOGS_TAB)}>
          <span class="label">Logs</span>
        </div>
      </div>
      <div class="content">
        {state.panels.every((panel) => panel.kind === "terminal") ? <div class="empty">Opening Argus...</div> : null}
        {state.panels.filter((panel) => panel.placeholder && panel.kind !== "editor" && panel.kind !== "terminal" && state.active === panel.id).map((panel) => (
          <div class="empty" key={`restoring-${panel.id}`}>Opening {panel.title}...</div>
        ))}
        {state.panels.map((panel) =>
          panel.kind === "editor" ? (
            <EditorPane key={panel.id} panel={panel} visible={state.active === panel.id} />
          ) : panel.kind === "terminal" ? null : (
            <Frame key={panel.id} panel={panel} visible={state.active === panel.id} />
          )
        )}
        <Logs visible={logsActive} />
        {state.welcomeOpen ? <StartScreen visible={welcomeActive} /> : null}
      </div>
      <TerminalPanel />
      </div>
      </div>
      <StatusBar />
      <QuickInput />
      <PopupMenuView />
      <div class="toasts">
        {state.progress.filter((entry) => entry.kind === "notification").map((entry) => (
          <div class="toast progress" key={entry.id} role="status">
            <div class="row">
              <div class="message">{entry.title}{entry.message ? `: ${entry.message}` : ""}</div>
              {entry.cancellable ? <button class="dismiss" title="Cancel" onClick={() => sendEvent("progress.cancel", { id: entry.id })}><Codicon id="close" /></button> : null}
            </div>
            <div class={`bar${entry.percent === undefined ? " indeterminate" : ""}`}><div style={{ width: `${entry.percent ?? 100}%` }} /></div>
          </div>
        ))}
        {state.toasts.map((toast) => (
          <ToastView key={toast.id} toast={toast} />
        ))}
      </div>
    </div>
  );
}

applyTheme(defaultTheme("dark"));
render(<App />, document.getElementById("root")!);
sendEvent("shell.ready");
