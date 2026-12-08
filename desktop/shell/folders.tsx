// Folders in the window page: the start screen (the Welcome tab), the folder name at the top of the sidebar and the
// folder menu it opens. Main does the opening (it decides which window shows a folder); this page only asks.
import { useEffect, useRef } from "preact/hooks";
import { baseName, recentName, revealLabel } from "../shared/folders.ts";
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
  if (name === "workspace.changed") {
    // A folder was added or removed, or the window moved to a saved workspace file.
    setFolders(params);
    // The start screen an empty window opened on has done its job once it has a folder.
    if (state.folder && state.welcomePinned) {
      closeWelcome();
    }
    changed();
    return true;
  }
  return false;
}

function setFolders(params: { folder?: string; folders?: string[]; folderLabel?: string; workspaceFile?: string; untitled?: boolean }): void {
  state.folder = params.folder ?? "";
  state.folders = params.folders ?? (params.folder ? [params.folder] : []);
  state.folderLabel = params.folderLabel ?? "No folder";
  state.workspaceFile = params.workspaceFile ?? "";
  state.untitled = Boolean(params.untitled);
}

// What the first shell.init says about the folder; an empty window opens on the start screen.
export function initFolders(params: { folder?: string; folders?: string[]; folderLabel?: string; workspaceFile?: string; untitled?: boolean; recent?: RecentEntry[] }): void {
  setFolders(params);
  state.recent = params.recent ?? [];
  if (!state.initialised) {
    state.initialised = true;
    if (!state.folder && !state.workspaceFile) {
      state.welcomeOpen = true;
      state.welcomePinned = true;
      state.welcomePinnedAt = Date.now();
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

// Whether the window is on a .code-workspace file (an untitled one counts).
const inWorkspace = () => Boolean(state.workspaceFile);

// Remove Folder from Workspace (the palette): which one?
function removeFolderMenu(): void {
  if (!inWorkspace() || state.folders.length === 0) {
    state.toasts = [...state.toasts, { id: Date.now(), severity: "info", message: "This window is not a workspace with several folders. Use Add Folder to Workspace first.", items: [] }];
    changed();
    return;
  }
  const items: QuickItem[] = state.folders.map((folder, index) => ({ handle: index, label: baseName(folder), description: folder, icon: ICON("folder") }));
  openShellPick({ id: "remove-folder", placeholder: "Remove which folder from the workspace?", items, pick: { accept: (handle) => sendEvent("folders.remove", { path: state.folders[handle] }), button: () => {} } });
}

// The pick of recent folders alone (Open Recent...) or with the actions (the sidebar header).
export function openFolderMenu(recentOnly: boolean): void {
  const actions: Array<{ label: string; icon: string; run(): void; when?: boolean }> = recentOnly
    ? []
    : [
        { label: "Open Folder...", icon: "folder-opened", run: () => sendEvent("folders.pick", {}) },
        { label: "Open Workspace from File...", icon: "root-folder-opened", run: () => sendEvent("folders.pickWorkspace", {}) },
        { label: "Add Folder to Workspace...", icon: "new-folder", run: () => sendEvent("folders.add") },
        { label: "Save Workspace As...", icon: "save-as", run: () => sendEvent("folders.saveAs"), when: Boolean(state.folder) },
        { label: revealLabel(state.platform), icon: "folder-library", run: () => sendEvent("folders.reveal"), when: Boolean(state.folder) && !inWorkspace() },
        { label: inWorkspace() ? "Close Workspace" : "Close Folder", icon: "close", run: () => sendEvent("folders.close"), when: Boolean(state.folder) || Boolean(state.workspaceFile) }
      ];
  const shown = actions.filter((action) => action.when !== false);
  const items: QuickItem[] = shown.map((action, index) => ({ handle: index, label: action.label, icon: ICON(action.icon) }));
  // The folders of a workspace, each with a button to take it out.
  const own = new Map<number, string>();
  if (!recentOnly && inWorkspace() && state.folders.length) {
    items.push({ handle: shown.length, label: "folders in this workspace", separator: true } as QuickItem);
    state.folders.forEach((folder, index) => {
      const handle = shown.length + 1 + index;
      own.set(handle, folder);
      items.push({ handle, label: baseName(folder), description: folder, icon: ICON("folder"), buttons: [{ icon: ICON("close"), tooltip: "Remove Folder from Workspace" }] });
    });
  }
  const recent = recentItems(shown.length + (own.size ? own.size + 1 : 0));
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
        } else if (own.has(handle)) {
          sendEvent("folders.reveal", { path: own.get(handle) });
        } else {
          shown[handle]?.run();
        }
      },
      button: (handle, index) => {
        if (own.has(handle)) {
          sendEvent("folders.remove", { path: own.get(handle) });
          return;
        }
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
shellActions.set("argus.shell.removeFolder", removeFolderMenu);
shellActions.set("argus.shell.openRecent", () => openFolderMenu(true));

// ---- the sidebar header -----------------------------------------------------------------------------------------

export function FolderHeader() {
  return (
    <button class="folder-header" data-folder-header title={state.workspaceFile ? `${state.untitled ? "Unsaved workspace" : state.workspaceFile}\n${state.folders.join("\n")}` : state.folder || "No folder is open. Click to open one."} aria-haspopup="dialog" onClick={() => openFolderMenu(false)}>
      <Codicon id={state.workspaceFile ? "root-folder" : state.folder ? "folder-opened" : "folder"} />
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
        <p class="start-subtitle">{state.folder || state.workspaceFile ? `Working in ${state.folderLabel}` : "Open a folder or workspace to work in. Sessions from every folder stay on the board."}</p>
        <h2>Start</h2>
        <div class="start-actions">
          <button ref={first} class="start-link" data-start="open-folder" onClick={(event) => sendEvent("folders.pick", { newWindow: event.ctrlKey || event.metaKey })}>
            <Codicon id="folder-opened" /> Open Folder...
          </button>
          <button class="start-link" data-start="open-workspace" onClick={(event) => sendEvent("folders.pickWorkspace", { newWindow: event.ctrlKey || event.metaKey })}>
            <Codicon id="root-folder-opened" /> Open Workspace from File...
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
