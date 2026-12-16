// The saved layout of one window: which webview tabs were open when it closed, so they can come back.
// File format (one JSON file per folder under <userData>/layouts/): { version: 1, active, tabs: [...] }.

export interface SavedTab {
  viewType: string;
  title: string;
  // The webview's latest setState value (what deserializeWebviewPanel receives), JSON.
  state?: unknown;
  // Position in the tab strip, 0-based. The list is stored in this order.
  index: number;
  // Panel options VS Code keeps for a revived panel.
  options?: { retainContextWhenHidden?: boolean; enableFindWidget?: boolean };
  // "editor": a text file (viewType is EDITOR_VIEW_TYPE, uri the file path). Absent: a webview panel.
  kind?: "editor";
  uri?: string;
}

export const EDITOR_VIEW_TYPE = "argus.editor";

export interface SavedLayout {
  version: 1;
  // Index of the active tab, or -1 when the Logs tab was active (or nothing was open).
  active: number;
  tabs: SavedTab[];
}

export const EMPTY_LAYOUT: SavedLayout = { version: 1, active: -1, tabs: [] };

// Whatever the file holds, as a valid layout; anything unusable is dropped and the rest kept in order.
export function parseLayout(raw: unknown): SavedLayout {
  const value = raw as Partial<SavedLayout> | undefined;
  if (!value || typeof value !== "object" || !Array.isArray(value.tabs)) {
    return { ...EMPTY_LAYOUT, tabs: [] };
  }
  const kept: Array<{ tab: SavedTab; original: number }> = [];
  value.tabs.forEach((entry, original) => {
    const tab = entry as Partial<SavedTab> | undefined;
    if (tab && tab.kind === "editor") {
      if (typeof tab.uri === "string" && tab.uri && typeof tab.title === "string") {
        kept.push({ tab: { kind: "editor", viewType: EDITOR_VIEW_TYPE, title: tab.title, uri: tab.uri, index: 0 }, original });
      }
    } else if (tab && typeof tab.viewType === "string" && tab.viewType && typeof tab.title === "string") {
      kept.push({ tab: { viewType: tab.viewType, title: tab.title, state: tab.state, index: 0, options: parseOptions(tab.options) }, original });
    }
  });
  const tabs = kept.map(({ tab }, index) => ({ ...tab, index }));
  const activeEntry = kept.findIndex(({ original }) => original === value.active);
  return { version: 1, active: activeEntry, tabs };
}

// The file for a window's layout: one per folder (and one for "no folder").
export function layoutFileName(workspaceKey: string): string {
  return `${workspaceKey}.json`;
}

function parseOptions(raw: unknown): SavedTab["options"] {
  const value = raw as { retainContextWhenHidden?: unknown; enableFindWidget?: unknown } | undefined;
  if (!value || typeof value !== "object") {
    return {};
  }
  return { retainContextWhenHidden: value.retainContextWhenHidden === true, enableFindWidget: value.enableFindWidget === true };
}
