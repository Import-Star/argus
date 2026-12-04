// The Argus Desktop window page: a tab strip, one iframe per webview panel, toasts and a Logs tab.
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { themeVariables } from "../shared/theme.ts";
import type { ThemeKind } from "../shared/theme.ts";
import { applyTheme, changed, getVersion, LOGS_TAB, state, subscribe } from "./store.ts";
import type { PanelState, Toast } from "./store.ts";

interface ShellBridge {
  send(message: unknown): void;
  onMessage(listener: (message: any) => void): void;
}
const bridge = (window as unknown as { argusShell: ShellBridge }).argusShell;

const frames = new Map<string, HTMLIFrameElement>();
const lastViewState = new Map<string, string>();
let toastId = 1;

const sendEvent = (name: string, params?: unknown) => bridge.send({ kind: "event", name, params });

function activate(id: string): void {
  if (state.active !== id) {
    state.active = id;
    changed();
  }
}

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
  const index = state.panels.findIndex((panel) => panel.id === id);
  if (index < 0) {
    return;
  }
  state.panels = state.panels.filter((panel) => panel.id !== id);
  frames.delete(id);
  lastViewState.delete(id);
  if (state.active === id) {
    state.active = state.panels[Math.min(index, state.panels.length - 1)]?.id ?? LOGS_TAB;
  }
  if (tellHost) {
    sendEvent("webview.closed", { id });
  }
  changed();
}

function patchPanel(id: string, patch: Partial<PanelState>): void {
  state.panels = state.panels.map((panel) => (panel.id === id ? { ...panel, ...patch } : panel));
  changed();
}

function reportViewStates(): void {
  for (const panel of state.panels) {
    const visible = state.active === panel.id;
    const key = `${visible}`;
    if (lastViewState.get(panel.id) !== key) {
      lastViewState.set(panel.id, key);
      sendEvent("webview.viewState", { id: panel.id, active: visible, visible });
    }
  }
}

function postThemeToFrames(kind: ThemeKind): void {
  for (const frame of frames.values()) {
    frame.contentWindow?.postMessage({ argusHost: true, kind: "theme", theme: kind, vars: themeVariables(kind) }, "*");
  }
}

function onHostEvent(name: string, params: any): void {
  switch (name) {
    case "shell.init":
      applyTheme(params.theme);
      state.logs = { ...params.logs, ...state.logs };
      state.logChannel ??= Object.keys(state.logs)[0];
      if (params.host?.kind === "failed") {
        addToast({ severity: "error", message: "Argus could not start.", detail: params.host.error, items: [] });
      }
      changed();
      break;
    case "theme.changed":
      applyTheme(params.kind);
      postThemeToFrames(params.kind);
      changed();
      break;
    case "shell.notice":
      addToast({ severity: params.severity, message: params.message, items: [] });
      break;
    case "webview.create": {
      state.panels = [...state.panels, { id: params.id, viewType: params.viewType, title: params.title, retain: Boolean(params.options?.retainContextWhenHidden), src: undefined }];
      // A panel opened with preserveFocus stays behind unless nothing else is open.
      if (!params.preserveFocus || !state.panels.some((panel) => panel.id === state.active)) {
        state.active = params.id;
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
      activate(params.id);
      break;
    case "webview.postMessage":
      frames.get(params.id)?.contentWindow?.postMessage({ argusHost: true, kind: "message", message: params.message }, "*");
      break;
    case "webview.dispose":
      closePanel(params.id, false);
      break;
    case "tab.focusIndex": {
      const target = state.panels[params.index];
      if (target) {
        activate(target.id);
      }
      break;
    }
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
      changed();
      break;
    default:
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
  return (
    <div class="app">
      <div class="tabs" role="tablist">
        {state.panels.map((panel) => (
          <div class={`tab${state.active === panel.id ? " active" : ""}`} role="tab" onClick={() => activate(panel.id)}>
            <span class="label">{panel.title}</span>
            <button class="close" title="Close" onClick={(event) => { event.stopPropagation(); closePanel(panel.id, true); }}>x</button>
          </div>
        ))}
        <div class="spacer" />
        <div class={`tab${logsActive ? " active" : ""}`} role="tab" onClick={() => activate(LOGS_TAB)}>
          <span class="label">Logs</span>
        </div>
      </div>
      <div class="content">
        {state.panels.length === 0 ? <div class="empty">Opening Argus...</div> : null}
        {state.panels.map((panel) => (
          <Frame key={panel.id} panel={panel} visible={state.active === panel.id} />
        ))}
        <Logs visible={logsActive} />
      </div>
      <div class="toasts">
        {state.toasts.map((toast) => (
          <ToastView key={toast.id} toast={toast} />
        ))}
      </div>
    </div>
  );
}

applyTheme("dark");
render(<App />, document.getElementById("root")!);
sendEvent("shell.ready");
