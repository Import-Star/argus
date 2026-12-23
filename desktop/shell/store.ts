// The window page's state, with a change notification the Preact app subscribes to.
import { defaultTheme } from "../shared/theme.ts";
import type { Theme, ThemeKind } from "../shared/theme.ts";
import type { Keybinding } from "../shared/keybinding.ts";
import type { Contributes, MenuEntry } from "../shared/menus.ts";
import type { FilterItem } from "../shared/quickFilter.ts";
import type { RecentEntry } from "../shared/folders.ts";
import { lookupFrom } from "../shared/whenClause.ts";
import type { ContextLookup } from "../shared/whenClause.ts";

export interface PanelState {
  id: string;
  viewType: string;
  title: string;
  retain: boolean;
  // URL of the page once the extension has set its html.
  src: string | undefined;
  // A tab saved by the last run that is not restored yet (it is restored when first shown).
  placeholder?: boolean;
  // A text editor tab (CodeMirror, desktop/shell/editor.tsx) rather than a webview.
  kind?: "webview" | "editor" | "terminal";
  // The file an editor tab shows (absolute path), for the Explorer to highlight.
  uri?: string;
  // Unsaved changes (editor tabs).
  dirty?: boolean;
  // A terminal whose process has ended (its tab stays so the output can be read).
  exited?: boolean;
}

export interface Toast {
  id: number;
  severity: "info" | "warning" | "error";
  message: string;
  detail?: string;
  items: Array<{ handle: number; title: string }>;
  // Answers the extension (the chosen handle, or undefined when dismissed).
  respond?: (handle: number | undefined) => void;
}

export const LOGS_TAB = "logs";
// The start screen's tab (not an extension panel).
export const WELCOME_TAB = "welcome";

export type WireColor = { theme: string } | { css: string };

export interface StatusItem {
  id: string;
  alignment: number;
  priority: number | undefined;
  seq: number;
  text: string;
  tooltip: string | undefined;
  clickable: boolean;
  color: WireColor | undefined;
  backgroundColor: WireColor | undefined;
  name: string | undefined;
  visible: boolean;
}

export interface QuickItem extends FilterItem {
  picked?: boolean;
  icon?: { id: string; color?: string };
  buttons?: Array<{ icon?: { id: string }; tooltip?: string }>;
  // Matched letters to highlight in the label and the description (Go to File), as half-open ranges.
  labelRanges?: Array<[number, number]>;
  descriptionRanges?: Array<[number, number]>;
}

// A pick the window page owns and answers itself (the folder menu, Go to File): no extension host involved.
export interface ShellPick {
  // `value` is what is typed in the box.
  accept(handle: number, modifiers: { newWindow: boolean; value: string }): void;
  button?(handle: number, index: number): void;
  // The items for what is typed, in order (they are all shown: the pick does no filtering of its own). Without it the
  // pick filters its items like any other.
  search?(value: string): QuickItem[];
}

export interface QuickState {
  id: string;
  // The command palette belongs to the window page; every other overlay to the extension host.
  owner: "host" | "shell";
  kind: "pick" | "input";
  title?: string;
  placeholder?: string;
  prompt?: string;
  value: string;
  valueSelection?: [number, number];
  password?: boolean;
  busy: boolean;
  enabled: boolean;
  ignoreFocusOut: boolean;
  canSelectMany: boolean;
  matchOnDescription: boolean;
  matchOnDetail: boolean;
  step?: number;
  totalSteps?: number;
  buttons: Array<{ icon?: { id: string }; tooltip?: string }>;
  items: QuickItem[];
  active: number[];
  selected: number[];
  validation?: { message: string; severity: number };
  shellPick?: ShellPick;
}

export interface ProgressEntry {
  id: number;
  kind: "notification" | "window" | "view";
  viewId?: string;
  title?: string;
  message?: string;
  // Unknown until the task reports an increment.
  percent?: number;
  cancellable: boolean;
}

export interface ViewProps {
  title?: string;
  description?: string;
  message?: string;
  badge?: { value: number; tooltip?: string };
}

export interface PopupMenu {
  x: number;
  y: number;
  groups: MenuEntry[][];
  run(entry: MenuEntry): void;
}

export interface ShellState {
  panels: PanelState[];
  active: string;
  toasts: Toast[];
  logs: Record<string, string>;
  logChannel: string | undefined;
  theme: ThemeKind;
  colours: Theme;
  platform: string;
  contributes: Contributes;
  keybindings: Keybinding[];
  commands: string[];
  settings: Record<string, unknown>;
  contextKeys: Record<string, unknown>;
  statusItems: Record<string, StatusItem>;
  // Tree views the extension has created, by view id.
  views: Record<string, ViewProps>;
  quick: QuickState | undefined;
  progress: ProgressEntry[];
  sidebarVisible: boolean;
  sidebarWidth: number;
  menu: PopupMenu | undefined;
  // The folder the window has open ("" for none), the name shown for it, and the recent list.
  folder: string;
  folderLabel: string;
  // Every folder of the window (several in a workspace), the .code-workspace file it is on ("" for none) and whether
  // that file is the app's own unsaved one.
  folders: string[];
  workspaceFile: string;
  untitled: boolean;
  recent: RecentEntry[];
  // The Welcome tab (the start screen) is open; pinned: it stays in front until the user picks another tab.
  welcomeOpen: boolean;
  welcomePinned: boolean;
  // When the start screen was pinned: panels opened in the first moments (the board, restored tabs) stay behind it, but
  // later ones (a command, a board click) come to the front.
  welcomePinnedAt: number;
  // The file a click in the Explorer is opening: that editor does not take the keyboard (once, within a few seconds).
  keepFocus: { file: string; until: number; under?: boolean } | undefined;
  initialised: boolean;
  // The terminal panel under the editor area: shown or not, its height in px, maximised (it fills the editor's space)
  // and which terminal it shows. Terminals are PanelState entries (kind "terminal") that are not editor tabs.
  terminalOpen: boolean;
  terminalHeight: number;
  terminalMaximized: boolean;
  terminalActive: string;
}

export const DEFAULT_TERMINAL_HEIGHT = 260;

export const state: ShellState = {
  panels: [],
  active: LOGS_TAB,
  toasts: [],
  logs: {},
  logChannel: undefined,
  theme: "dark",
  colours: defaultTheme("dark"),
  platform: "win32",
  contributes: {},
  keybindings: [],
  commands: [],
  settings: {},
  contextKeys: {},
  statusItems: {},
  views: {},
  quick: undefined,
  progress: [],
  sidebarVisible: true,
  sidebarWidth: 280,
  menu: undefined,
  folder: "",
  folderLabel: "No folder",
  folders: [],
  workspaceFile: "",
  untitled: false,
  recent: [],
  welcomeOpen: false,
  welcomePinned: false,
  welcomePinnedAt: 0,
  keepFocus: undefined,
  initialised: false,
  terminalOpen: false,
  terminalHeight: DEFAULT_TERMINAL_HEIGHT,
  terminalMaximized: false,
  terminalActive: ""
};

// Context keys for `when` clauses: what the extension set, the settings, and what the page itself knows.
// A file path compared across the Explorer and the editor: one slash style, and no case on Windows and macOS.
export function focusKey(file: string): string {
  const slashed = file.replace(/\\/g, "/");
  return state.platform === "linux" ? slashed : slashed.toLowerCase();
}

export function contextLookup(extra: Record<string, unknown> = {}): ContextLookup {
  return lookupFrom(
    {
      isMac: state.platform === "darwin",
      isWindows: state.platform === "win32",
      isLinux: state.platform === "linux",
      "argus.desktop": true,
      ...state.contextKeys,
      ...extra
    },
    state.settings
  );
}

const listeners = new Set<() => void>();
let version = 0;

export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const getVersion = () => version;
export function changed(): void {
  version++;
  for (const listener of [...listeners]) {
    listener();
  }
}

export function applyTheme(theme: Theme): void {
  const { kind } = theme;
  state.theme = kind;
  state.colours = theme;
  const root = document.documentElement;
  for (const [name, value] of Object.entries(theme.vars)) {
    root.style.setProperty(name, value);
  }
  root.style.colorScheme = kind;
  for (const target of [root, document.body]) {
    target?.classList.remove("vscode-dark", "vscode-light");
    target?.classList.add(kind === "light" ? "vscode-light" : "vscode-dark");
  }
}

// Makes a tab the one in front.
export function activatePanel(id: string): void {
  if (id !== WELCOME_TAB) {
    state.welcomePinned = false;
  }
  // An editor or panel brought to the front un-maximises the terminal panel, even when it was already the active one.
  if (state.active !== id || state.terminalMaximized) {
    state.active = id;
    state.terminalMaximized = false;
    changed();
  }
}

// Takes a tab out; the one that took its place (or the Logs tab) comes to the front.
export function removePanel(id: string): boolean {
  const index = state.panels.findIndex((panel) => panel.id === id);
  if (index < 0) {
    return false;
  }
  // Where the tab sat among the tabs (terminals are in the same list but are not tabs).
  const at = state.panels.slice(0, index).filter((panel) => panel.kind !== "terminal").length;
  state.panels = state.panels.filter((panel) => panel.id !== id);
  if (state.terminalActive === id) {
    // The next terminal of the panel shows; the last one closing closes the panel (as in VS Code).
    state.terminalActive = [...state.panels].reverse().find((panel) => panel.kind === "terminal")?.id ?? "";
    if (!state.terminalActive) {
      state.terminalOpen = false;
      state.terminalMaximized = false;
    }
  }
  if (state.active === id) {
    const tabs = state.panels.filter((panel) => panel.kind !== "terminal");
    state.active = tabs[Math.min(at, tabs.length - 1)]?.id ?? LOGS_TAB;
  }
  changed();
  return true;
}

// True while the start screen of an empty window is still holding the front during start-up; a panel opened after
// that moment releases the pin and takes the front like any other.
export function startPinned(): boolean {
  if (state.welcomePinned && Date.now() - state.welcomePinnedAt > 2500) {
    state.welcomePinned = false;
  }
  return state.welcomePinned;
}
