// The Explorer section of the sidebar: the files of the window's folders as a tree. The tree model is in
// shared/explorer.ts (lazy: a folder is listed when it is first opened); main lists directories, watches the open
// ones and does the file operations (main/explorer.ts). This page draws the tree, handles the keyboard and the menu.
import { useEffect, useRef } from "preact/hooks";
import { ExplorerModel, validateName } from "../shared/explorer.ts";
import type { ExplorerRow, ListResult } from "../shared/explorer.ts";
import type { MenuEntry } from "../shared/menus.ts";
import { sendEvent } from "./bridge.ts";
import { Codicon } from "./icons.tsx";
import { openMenu } from "./menu.tsx";
import { changed, focusKey, state, subscribe } from "./store.ts";

let model: ExplorerModel | undefined;
const pending = new Map<number, (result: ListResult) => void>();
let sequence = 1;
let sectionOpen = true;
let selectedPath = "";
// What was last sent or done, so a change of anything else does not repeat it.
let lastFolders = "";
let lastExclude = "";
let lastWatched = "";
let lastSaved = "";
let lastActive = "";
let restored: { expanded: string[]; open: boolean } | undefined;
let hadSavedState = false;
// Until this time (after a folder rename) the tabs that close and reopen do not move the selection off the folder.
let keepSelection = 0;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
// The folders of the last sync, to tell which roots are new.
let prevFolders: string[] = [];
let scrollTo = "";
// A reveal can wait on a directory listing; only the latest call may move the selection.
let revealSeq = 0;

const caseless = () => state.platform === "win32" || state.platform === "darwin";
const separator = () => (state.platform === "win32" ? "\\" : "/");

function requestList(dir: string): Promise<ListResult> {
  return new Promise((resolve) => {
    const seq = sequence++;
    pending.set(seq, resolve);
    sendEvent("explorer.list", { seq, dir });
  });
}

function getModel(): ExplorerModel {
  model ??= new ExplorerModel(requestList, changed, { separator: separator(), caseless: caseless() });
  return model;
}

// What the first shell.init says: the saved state of the section, then the folders.
export function initExplorer(saved: unknown): void {
  // The first render may have made a model before the platform was known, with Windows separators.
  if (!restored) {
    model = undefined;
  }
  const value = saved as { expanded?: unknown; open?: unknown } | undefined;
  hadSavedState = Boolean(value && typeof value === "object");
  restored = { expanded: Array.isArray(value?.expanded) ? value.expanded.filter((entry): entry is string => typeof entry === "string") : [], open: value?.open !== false };
  sectionOpen = restored.open;
  restored.expanded.forEach((dir) => getModel().expanded.add(dir));
  lastSaved = JSON.stringify({ expanded: [...getModel().expanded].sort(), open: sectionOpen });
  sync();
}

export function handleExplorerEvent(name: string, params: any): boolean {
  switch (name) {
    case "explorer.listed": {
      const resolve = pending.get(params.seq);
      pending.delete(params.seq);
      resolve?.(params.error !== undefined ? { error: String(params.error) } : (params.entries ?? []));
      return true;
    }
    case "explorer.renamed": {
      const from = String(params.from);
      const to = String(params.to);
      getModel().renamed(from, to);
      // The selection follows the rename.
      const fold = (file: string) => {
        const slashed = file.replace(/\\/g, "/");
        return state.platform === "linux" ? slashed : slashed.toLowerCase();
      };
      const fromKey = fold(getModel().canonical(from));
      // The active file under the renamed path is the same file under its new name, so the tab reopening there is no change of tab.
      const activeKey = fold(lastActive);
      if (lastActive && (activeKey === fromKey || activeKey.startsWith(`${fromKey}/`))) {
        lastActive = to + lastActive.slice(from.length);
      }
      const selectedKey = fold(selectedPath);
      if (selectedPath && (selectedKey === fromKey || selectedKey.startsWith(`${fromKey}/`))) {
        selectedPath = getModel().canonical(to) + selectedPath.slice(getModel().canonical(from).length);
        scrollTo = selectedPath;
        changed();
      }
      return true;
    }
    case "explorer.changed":
      getModel().changedOnDisk(String(params.dir));
      return true;
    case "explorer.reveal":
      void revealAndSelect(String(params.path));
      return true;
    case "explorer.error": {
      // A refused rename reopens nothing, so release the holds.
      keepSelection = 0;
      state.keepFocus = undefined;
      const id = Date.now() + Math.random();
      state.toasts = [...state.toasts, { id, severity: "error", message: String(params.message), items: [] }];
      setTimeout(() => {
        state.toasts = state.toasts.filter((toast) => toast.id !== id);
        changed();
      }, 8000);
      changed();
      return true;
    }
    default:
      return false;
  }
}

// `open`: an explicit reveal (a new folder) also unfolds the section; a change of the active editor does not, so a
// section the user folded stays folded.
async function revealAndSelect(file: string, open = true): Promise<void> {
  const m = getModel();
  const ticket = ++revealSeq;
  if (!open && !sectionOpen) {
    return;
  }
  const revealed = await m.reveal(file);
  if (ticket !== revealSeq) {
    return;
  }
  if (revealed) {
    sectionOpen = sectionOpen || open;
    selectedPath = m.canonical(file);
    scrollTo = selectedPath;
    changed();
  }
}

// Called on every change of the page's state: folders, the exclude setting, the active file, what to watch and keep.
function sync(): void {
  const m = getModel();
  const folders = JSON.stringify(state.folders);
  if (folders !== lastFolders && restored) {
    const first = lastFolders === "";
    lastFolders = folders;
    const before = prevFolders;
    prevFolders = [...state.folders];
    m.setRoots(state.folders);
    if (state.folders.length > 1) {
      // First sight of the window: open every root unless a saved state says otherwise. Later: open the roots that are
      // new, and the former single root when the window goes to several (its children were the top level); roots that
      // were already there keep the state the user left them in.
      const known = new Set(before.map(focusKey));
      const wasSingle = before.length === 1;
      for (const root of state.folders) {
        if (first ? !hadSavedState : wasSingle || !known.has(focusKey(root))) {
          void m.toggle(root, true);
        }
      }
    }
  }
  const exclude = JSON.stringify(state.settings["argus.desktop.explorer.exclude"] ?? null);
  if (exclude !== lastExclude) {
    const first = lastExclude === "";
    lastExclude = exclude;
    if (!first) {
      m.reload();
    }
  }
  const active = state.panels.find((panel) => panel.id === state.active && panel.kind === "editor")?.uri ?? "";
  // While a folder rename holds the selection, a tab switch is not revealed (the renamed folder keeps the selection).
  // (focusKey: the reopened tab's path form may differ in separators or drive-letter case without being another file.)
  if (focusKey(active) !== focusKey(lastActive)) {
    if (Date.now() < keepSelection) {
      // Held: lastActive stays, so the tab is revealed when the hold ends (a timer re-runs this then).
      if (!holdTimer) {
        holdTimer = setTimeout(() => {
          holdTimer = undefined;
          sync();
        }, Math.max(0, keepSelection - Date.now()) + 20);
      }
    } else {
      lastActive = active;
      if (active && restored) {
        void revealAndSelect(active, false);
      }
    }
  } else {
    lastActive = active;
  }
  const watched = JSON.stringify(m.watched().sort());
  if (watched !== lastWatched) {
    lastWatched = watched;
    sendEvent("explorer.watch", { dirs: m.watched() });
  }
  if (restored) {
    const saved = JSON.stringify({ expanded: [...m.expanded].sort(), open: sectionOpen });
    if (saved !== lastSaved) {
      lastSaved = saved;
      sendEvent("explorer.state", { expanded: [...m.expanded], open: sectionOpen });
    }
  }
}

subscribe(sync);

const parentOf = (file: string) => file.replace(/[\\/][^\\/]*$/, "") || file;

function dirForNew(): string | undefined {
  const m = getModel();
  const row = m.rows().find((candidate) => candidate.path === selectedPath);
  if (row) {
    return row.dir ? row.path : parentOf(row.path);
  }
  return m.roots[0];
}

async function startNew(mode: "new-file" | "new-folder", dir = dirForNew()): Promise<void> {
  if (!dir) {
    return;
  }
  const m = getModel();
  sectionOpen = true;
  if (m.roots.length > 1 || dir !== m.roots[0]) {
    await m.toggle(dir, true);
  } else {
    await m.load(dir);
  }
  m.startEdit(mode, dir);
}

function startRename(row: ExplorerRow): void {
  if (!row.root) {
    getModel().startEdit("rename", row.path);
  }
}

// `keepFocus`: a click leaves the keyboard in the tree (so F2 and Delete go on working); Enter moves into the editor.
function openFile(file: string, keepFocus = false): void {
  state.keepFocus = keepFocus ? { file: focusKey(file), until: Date.now() + 5000 } : undefined;
  sendEvent("command.run", { command: "argus.desktop.openInEditor", args: [file] });
}

function commit(row: ExplorerRow, value: string): string | undefined {
  const problem = validateName(value, state.platform === "win32");
  if (problem) {
    return problem;
  }
  const m = getModel();
  if (row.editing === "rename") {
    if (value !== row.name) {
      // The renamed file's editor tab reopens under the new name without taking the keyboard from the tree.
      // A renamed folder: its open files reopen under it, and the selection stays on the folder.
      const sep = row.path.includes("\\") ? "\\" : "/";
      const renamed = parentOf(row.path) + sep + value;
      // Only when an editor tab is open under the folder is there anything to reopen (and to hold the selection for).
      const prefix = focusKey(row.path) + "/";
      // Only the active tab, when clean, reopens with focus; background and dirty tabs do not, so they set no hold.
      const activePanel = state.panels.find((panel) => panel.id === state.active && panel.kind === "editor");
      const underFolder = row.dir && !!activePanel && !activePanel.dirty && typeof activePanel.uri === "string" && focusKey(activePanel.uri).startsWith(prefix);
      state.keepFocus = { file: focusKey(renamed), until: Date.now() + 5000, under: underFolder };
      if (underFolder) {
        keepSelection = Date.now() + 3000;
      }
      sendEvent("explorer.rename", { path: row.path, name: value });
    }
  } else {
    sendEvent("explorer.create", { parent: m.edit?.path, name: value, kind: row.editing === "new-folder" ? "folder" : "file" });
  }
  m.endEdit();
  focusTree();
  return undefined;
}

function focusTree(): void {
  document.querySelector<HTMLElement>(".explorer-body")?.focus();
}

function menuFor(row: ExplorerRow): MenuEntry[][] {
  const entry = (command: string, title: string, order: number, group: string): MenuEntry => ({ command, title, group, order });
  const reveal = state.platform === "darwin" ? "Reveal in Finder" : state.platform === "win32" ? "Reveal in File Explorer" : "Open Containing Folder";
  return [
    [entry("newFile", "New File...", 0, "1"), entry("newFolder", "New Folder...", 1, "1")],
    [entry("reveal", reveal, 0, "2"), entry("terminal", "Open in Terminal", 1, "2")],
    [entry("copyPath", "Copy Path", 0, "3"), entry("copyRelative", "Copy Relative Path", 1, "3")],
    ...(row.root ? [] : [[entry("rename", "Rename...", 0, "4"), entry("delete", "Delete", 1, "4")]])
  ];
}

function runMenu(row: ExplorerRow, command: string): void {
  switch (command) {
    case "newFile":
      return void startNew("new-file", row.dir ? row.path : parentOf(row.path));
    case "newFolder":
      return void startNew("new-folder", row.dir ? row.path : parentOf(row.path));
    case "reveal":
      return sendEvent("explorer.reveal", { path: row.path });
    case "terminal":
      return sendEvent("explorer.terminal", { path: row.path, dir: row.dir });
    case "copyPath":
      return sendEvent("explorer.copyPath", { path: row.path, relative: false });
    case "copyRelative":
      return sendEvent("explorer.copyPath", { path: row.path, relative: true });
    case "rename":
      return startRename(row);
    case "delete":
      return sendEvent("explorer.delete", { path: row.path });
  }
}

function NameInput({ row }: { row: ExplorerRow }) {
  const input = useRef<HTMLInputElement>(null);
  const error = useRef<string | undefined>(undefined);
  useEffect(() => {
    const element = input.current;
    if (element) {
      element.focus();
      // A rename selects the name without its extension, as VS Code does.
      const dot = row.editing === "rename" && !row.dir ? element.value.lastIndexOf(".") : -1;
      element.setSelectionRange(0, dot > 0 ? dot : element.value.length);
    }
  }, []);
  const show = (message: string | undefined) => {
    error.current = message;
    input.current?.classList.toggle("invalid", Boolean(message));
    if (input.current) {
      input.current.title = message ?? "";
    }
  };
  return (
    <input
      ref={input}
      class="explorer-input"
      data-explorer-input
      aria-label={row.editing === "rename" ? "Rename" : row.editing === "new-folder" ? "New folder name" : "New file name"}
      defaultValue={row.name}
      onClick={(event) => event.stopPropagation()}
      onInput={(event) => show(event.currentTarget.value ? validateName(event.currentTarget.value, state.platform === "win32") : undefined)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          const problem = commit(row, event.currentTarget.value);
          if (problem) {
            show(problem);
          }
        } else if (event.key === "Escape") {
          event.preventDefault();
          getModel().endEdit();
          focusTree();
        }
      }}
      onBlur={() => {
        // Leaving the box abandons the edit (an invalid name can't be kept).
        if (getModel().edit) {
          getModel().endEdit();
        }
      }}
    />
  );
}

const rowId = (file: string) => `explorer-row-${file.replace(/[^A-Za-z0-9_-]/g, "_")}`;

function Row({ row }: { row: ExplorerRow }) {
  const m = getModel();
  const label = row.name;
  const select = () => {
    selectedPath = row.path;
    changed();
  };
  const icon = row.root ? "root-folder" : row.dir ? (row.open ? "folder-opened" : "folder") : "file";
  return (
    <div
      id={rowId(row.path)}
      class={`tree-row explorer-row${selectedPath === row.path ? " selected" : ""}${row.ignored ? " ignored" : ""}${row.error ? " error" : ""}`}
      style={{ paddingLeft: `${8 + row.depth * 14}px` }}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-selected={selectedPath === row.path}
      aria-expanded={row.dir ? row.open : undefined}
      data-explorer-path={row.path}
      data-explorer-name={row.name}
      title={row.error ?? (row.ignored ? `${row.path} (ignored by git)` : row.path)}
      onClick={() => {
        select();
        if (row.dir) {
          void m.toggle(row.path);
        } else {
          openFile(row.path, true);
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        select();
        openMenu(event.clientX, event.clientY, menuFor(row), (entry) => runMenu(row, entry.command));
      }}
    >
      <span class="twistie">{row.dir ? <Codicon id={row.open ? "chevron-down" : "chevron-right"} /> : null}</span>
      <Codicon id={row.loading ? "loading" : icon} modifier={row.loading ? "spin" : undefined} />
      {row.editing ? <NameInput row={row} /> : <span class="tree-label explorer-label">{label}</span>}
    </div>
  );
}

function visibleRows(): ExplorerRow[] {
  return getModel().rows();
}

function onKey(event: KeyboardEvent): void {
  if ((event.target as HTMLElement).closest("[data-explorer-input]")) {
    return;
  }
  const rows = visibleRows().filter((row) => !row.editing);
  const index = rows.findIndex((row) => row.path === selectedPath);
  const row = rows[index];
  const move = (target: ExplorerRow | undefined) => {
    if (target) {
      selectedPath = target.path;
      scrollTo = target.path;
      changed();
    }
  };
  const m = getModel();
  switch (event.key) {
    case "ArrowDown":
      move(rows[Math.min(rows.length - 1, index + 1)]);
      break;
    case "ArrowUp":
      move(rows[Math.max(0, index - 1)]);
      break;
    case "Home":
      move(rows[0]);
      break;
    case "End":
      move(rows[rows.length - 1]);
      break;
    case "ArrowRight":
      if (row?.dir && !row.open) {
        void m.toggle(row.path, true);
      } else if (row?.dir && row.open) {
        move(rows[index + 1]);
      }
      break;
    case "ArrowLeft":
      if (row?.dir && row.open) {
        void m.toggle(row.path, false);
      } else if (row) {
        move([...rows.slice(0, index)].reverse().find((candidate) => candidate.dir && candidate.depth < row.depth));
      }
      break;
    case "Enter":
      if (row?.dir) {
        void m.toggle(row.path);
      } else if (row) {
        openFile(row.path);
      }
      break;
    case "F2":
      if (row) {
        startRename(row);
      }
      break;
    case "Delete":
    case "Backspace":
      if ((event.key === "Delete" || (state.platform === "darwin" && event.metaKey)) && row && !row.root) {
        sendEvent("explorer.delete", { path: row.path });
      }
      break;
    default:
      return;
  }
  event.preventDefault();
}

export function ExplorerPane() {
  const m = getModel();
  const rows = visibleRows();
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scrollTo) {
      const target = scrollTo;
      scrollTo = "";
      body.current?.querySelector(`[data-explorer-path="${CSS.escape(target)}"]`)?.scrollIntoView({ block: "nearest" });
    }
  });
  const hasFolder = state.folders.length > 0;
  const title = (command: string, label: string, icon: string, run: () => void) => (
    <button class="icon-button" title={label} aria-label={label} data-command={command} onClick={(event) => { event.stopPropagation(); run(); }}>
      <Codicon id={icon} />
    </button>
  );
  const toggleSection = () => {
    sectionOpen = !sectionOpen;
    changed();
    // The active file may have changed while the section was folded.
    if (sectionOpen && lastActive) {
      void revealAndSelect(lastActive, false);
    }
  };
  return (
    <section class="pane explorer" data-explorer>
      <div class="pane-header explorer-header" role="button" tabIndex={0} aria-expanded={sectionOpen} data-explorer-header onClick={toggleSection} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); toggleSection(); } }}>
        <Codicon id={sectionOpen ? "chevron-down" : "chevron-right"} />
        <span class="pane-title">Explorer</span>
        <span class="spacer" />
        {hasFolder && sectionOpen ? (
          <>
            {title("explorer.newFile", "New File...", "new-file", () => void startNew("new-file"))}
            {title("explorer.newFolder", "New Folder...", "new-folder", () => void startNew("new-folder"))}
            {title("explorer.refresh", "Refresh Explorer", "refresh", () => m.reload())}
            {title("explorer.collapse", "Collapse Folders in Explorer", "collapse-all", () => m.collapseAll())}
          </>
        ) : null}
      </div>
      {sectionOpen ? (
        hasFolder ? (
          <div class="pane-body explorer-body" ref={body} role="tree" aria-label="Files" tabIndex={0} aria-activedescendant={selectedPath ? rowId(selectedPath) : undefined} onKeyDown={onKey}>
            {rows.map((row) => (row.root && row.error ? <div class="pane-message error" key={row.path}>{row.error}</div> : <Row key={row.path || `new-${row.depth}`} row={row} />))}
          </div>
        ) : (
          <div class="welcome explorer-empty" data-explorer-empty>
            <p>You have not yet opened a folder.</p>
            <button class="welcome-button" data-command="explorer.openFolder" onClick={() => sendEvent("folders.pick", {})}>
              Open Folder
            </button>
          </div>
        )
      ) : null}
    </section>
  );
}
