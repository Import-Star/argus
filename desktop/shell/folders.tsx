// Folders in the window page: the start screen (the Welcome tab), the folder name at the top of the sidebar and the
// folder menu it opens. Main does the opening (it decides which window shows a folder); this page only asks.
import { useEffect, useRef } from "preact/hooks";
import { recentName, revealLabel } from "../shared/folders.ts";
import type { RecentEntry } from "../shared/folders.ts";
import { shellActions } from "./actions.ts";
import { sendEvent } from "./bridge.ts";
import { Codicon } from "./icons.tsx";
import { openShellPick } from "./quickinput.tsx";
import { changed, state, WELCOME_TAB } from "./store.ts";
import type { QuickItem } from "./store.ts";

const openEntry = (entry: RecentEntry, newWindow: boolean) => sendEvent("folders.open", { path: entry.path, newWindow });

export function showWelcome(): void {
  state.welcomeOpen = true;
  state.active = WELCOME_TAB;
  changed();
}

export function closeWelcome(): void {
  if (!state.welcomeOpen) {
    return;
  }
  state.welcomeOpen = false;
  state.welcomePinned = false;
  if (state.active === WELCOME_TAB) {
    state.active = state.panels[0]?.id ?? "logs";
  }
  changed();
}

// Events from main about folders. False for any other event.
export function handleFolderEvent(name: string, params: any): boolean {
  if (name === "recent.changed") {
    state.recent = params.recent ?? [];
    changed();
    return true;
  }
  return false;
}

// What the first shell.init says about the folder; an empty window opens on the start screen.
export function initFolders(params: { folder?: string; folderLabel?: string; recent?: RecentEntry[] }): void {
  state.folder = params.folder ?? "";
  state.folderLabel = params.folderLabel ?? "No folder";
  state.recent = params.recent ?? [];
  if (!state.initialised) {
    state.initialised = true;
    if (!state.folder) {
      state.welcomeOpen = true;
      state.welcomePinned = true;
      state.active = WELCOME_TAB;
    }
  }
}

// ---- the folder menu --------------------------------------------------------------------------------------------

const ICON = (id: string) => ({ id });

function recentItems(first: number): { items: QuickItem[]; entries: Map<number, RecentEntry> } {
  const entries = new Map<number, RecentEntry>();
  const items: QuickItem[] = [];
  if (state.recent.length) {
    items.push({ handle: first, label: "recently opened", separator: true } as QuickItem);
  }
  state.recent.forEach((entry, index) => {
    const handle = first + 1 + index;
    entries.set(handle, entry);
    items.push({ handle, label: recentName(entry), description: entry.path, icon: ICON(entry.kind === "workspace" ? "root-folder" : "folder"), buttons: [{ icon: ICON("empty-window"), tooltip: "Open in New Window" }, { icon: ICON("close"), tooltip: "Remove from Recently Opened" }] });
  });
  return { items, entries };
}

// The pick of recent folders alone (Open Recent...) or with the actions (the sidebar header).
export function openFolderMenu(recentOnly: boolean): void {
  const actions: Array<{ label: string; icon: string; run(): void; when?: boolean }> = recentOnly
    ? []
    : [
        { label: "Open Folder...", icon: "folder-opened", run: () => sendEvent("folders.pick", {}) },
        { label: revealLabel(state.platform), icon: "folder-library", run: () => sendEvent("folders.reveal"), when: Boolean(state.folder) },
        { label: "Close Folder", icon: "close", run: () => sendEvent("folders.close"), when: Boolean(state.folder) }
      ];
  const shown = actions.filter((action) => action.when !== false);
  const items: QuickItem[] = shown.map((action, index) => ({ handle: index, label: action.label, icon: ICON(action.icon) }));
  const recent = recentItems(shown.length);
  items.push(...recent.items);
  if (items.length === 0) {
    state.toasts = [...state.toasts, { id: Date.now(), severity: "info", message: "No recent folders yet.", items: [] }];
    changed();
    return;
  }
  openShellPick({
    id: "folders",
    placeholder: recentOnly ? "Open a recent folder" : state.folder ? `${state.folderLabel}: switch folder` : "Open a folder",
    items,
    pick: {
      accept: (handle, { newWindow }) => {
        const entry = recent.entries.get(handle);
        if (entry) {
          openEntry(entry, newWindow);
        } else {
          shown[handle]?.run();
        }
      },
      button: (handle, index) => {
        const entry = recent.entries.get(handle);
        if (!entry) {
          return;
        }
        if (index === 0) {
          openEntry(entry, true);
        } else {
          sendEvent("folders.removeRecent", { path: entry.path });
        }
      }
    }
  });
}

shellActions.set("argus.shell.showWelcome", showWelcome);
shellActions.set("argus.shell.folderMenu", () => openFolderMenu(false));
shellActions.set("argus.shell.openRecent", () => openFolderMenu(true));

// ---- the sidebar header -----------------------------------------------------------------------------------------

export function FolderHeader() {
  return (
    <button class="folder-header" data-folder-header title={state.folder || "No folder is open. Click to open one."} aria-haspopup="dialog" onClick={() => openFolderMenu(false)}>
      <Codicon id={state.folder ? "folder-opened" : "folder"} />
      <span class="folder-name">{state.folderLabel}</span>
      <span class="spacer" />
      <Codicon id="chevron-down" />
    </button>
  );
}

// ---- the start screen -------------------------------------------------------------------------------------------

export function StartScreen({ visible }: { visible: boolean }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (visible) {
      first.current?.focus();
    }
  }, [visible]);
  return (
    <div class={`start${visible ? "" : " hidden"}`} data-start-screen role="region" aria-label="Welcome">
      <div class="start-inner">
        <h1>Argus Desktop</h1>
        <p class="start-subtitle">{state.folder ? `Working in ${state.folderLabel}` : "Open a folder to work in. Sessions from every folder stay on the board."}</p>
        <h2>Start</h2>
        <div class="start-actions">
          <button ref={first} class="start-link" data-start="open-folder" onClick={(event) => sendEvent("folders.pick", { newWindow: event.ctrlKey || event.metaKey })}>
            <Codicon id="folder-opened" /> Open Folder...
          </button>
        </div>
        <h2>Recent</h2>
        {state.recent.length === 0 ? <p class="start-empty">No recent folders yet.</p> : null}
        <ul class="start-recent">
          {state.recent.map((entry) => (
            <li class="start-row" key={`${entry.kind}:${entry.path}`}>
              <button class="start-link start-entry" data-recent={entry.path} title={`${entry.path}\nCtrl/Cmd-click opens it in a new window.`} onClick={(event) => openEntry(entry, event.ctrlKey || event.metaKey)}>
                <Codicon id={entry.kind === "workspace" ? "root-folder" : "folder"} />
                <span class="start-name">{recentName(entry)}</span>
                <span class="start-path">{entry.path}</span>
              </button>
              <button class="icon-button" title="Open in New Window" aria-label={`Open ${recentName(entry)} in a new window`} onClick={() => openEntry(entry, true)}>
                <Codicon id="empty-window" />
              </button>
              <button class="icon-button" title="Remove from Recently Opened" aria-label={`Remove ${recentName(entry)} from the recent list`} data-remove-recent={entry.path} onClick={() => sendEvent("folders.removeRecent", { path: entry.path })}>
                <Codicon id="close" />
              </button>
            </li>
          ))}
        </ul>
        {state.recent.length ? (
          <button class="start-link start-clear" data-start="clear-recent" onClick={() => sendEvent("folders.clearRecent")}>
            Clear recent
          </button>
        ) : null}
      </div>
    </div>
  );
}
