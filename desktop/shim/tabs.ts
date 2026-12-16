// The one editor group: every tab (webview panels, text editors, later terminals) in order, the active one,
// window.tabGroups, and the layout written to disk. The kinds of tab register themselves here.
import type { SavedLayout, SavedTab } from "../shared/layout.ts";
import type { Runtime } from "./runtime.ts";
import { EventEmitter } from "./types.ts";

export interface TabEntry {
  // The tab as the saved layout keeps it; undefined for tabs that are not restored after a restart.
  saved(): Omit<SavedTab, "index"> | undefined;
  // Send the tab to a (re)loaded window page again.
  replay(): void;
}

// How long after a change the layout is written to disk (it is also written when the window closes).
const SAVE_DELAY_MS = 1000;

export type TabsChange = { opened: any[]; closed: any[]; changed: any[] };

export function createTabs(runtime: Runtime) {
  const tabsChanged = new EventEmitter<TabsChange>();
  const groupsChanged = new EventEmitter<TabsChange>();
  // Fires (after the local copies are updated) when the active tab is a different one.
  const activeChanged = new EventEmitter<any | undefined>();
  const group: any = { viewColumn: 1, isActive: true, activeTab: undefined, tabs: [] };
  const entries = new Map<any, TabEntry>();
  const tabGroups = {
    get all() {
      return [group];
    },
    get activeTabGroup() {
      return group;
    },
    onDidChangeTabs: tabsChanged.event,
    onDidChangeTabGroups: groupsChanged.event,
    async close() {
      return false;
    }
  };

  // Makes `tab` the active one (or none); returns the tabs whose state changed, `tab` first.
  const setActive = (tab: any | undefined): any[] => {
    const previous = group.activeTab;
    const changed = [tab, previous].filter((entry, index, all) => entry && all.indexOf(entry) === index);
    for (const entry of group.tabs as any[]) {
      entry.isActive = entry === tab;
    }
    group.activeTab = tab;
    if (previous !== tab) {
      activeChanged.fire(tab);
    }
    return changed;
  };

  // A tab became active without being opened or closed: listeners hear about every tab whose state changed.
  const activate = (tab: any): void => {
    if (group.activeTab === tab) {
      return;
    }
    tabsChanged.fire({ opened: [], closed: [], changed: setActive(tab) });
  };

  // A new tab at the end, active.
  const track = (tab: any, entry: TabEntry, options: { activate?: boolean } = {}): void => {
    entries.set(tab, entry);
    group.tabs.push(tab);
    const changed = options.activate === false ? [] : setActive(tab).filter((other) => other !== tab);
    tabsChanged.fire({ opened: [tab], closed: [], changed });
  };

  const untrack = (tab: any): void => {
    if (!entries.delete(tab)) {
      return;
    }
    group.tabs = group.tabs.filter((other: unknown) => other !== tab);
    if (group.activeTab === tab) {
      setActive(group.tabs[group.tabs.length - 1]);
    }
    // The tab that is active now is reported as changed, as VS Code does when one next to it closes.
    tabsChanged.fire({ opened: [], closed: [tab], changed: group.activeTab ? [group.activeTab] : [] });
  };

  const fireChanged = (tab: any): void => tabsChanged.fire({ opened: [], closed: [], changed: [tab] });

  // The layout written to disk: every restorable tab in order.
  const snapshot = (): SavedLayout => {
    const tabs: SavedTab[] = [];
    let active = -1;
    for (const tab of group.tabs as any[]) {
      const saved = entries.get(tab)?.saved();
      if (saved) {
        if (tab === group.activeTab) {
          active = tabs.length;
        }
        tabs.push({ ...saved, index: tabs.length });
      }
    }
    return { version: 1, active, tabs };
  };

  let frozen = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleSave = (): void => {
    if (frozen) {
      return;
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => runtime.notify("layout.save", { layout: snapshot() }), SAVE_DELAY_MS);
    saveTimer.unref?.();
  };
  tabsChanged.event(scheduleSave);

  return {
    group,
    tabGroups,
    tabsChanged,
    activeChanged,
    setActive,
    activate,
    track,
    untrack,
    fireChanged,
    snapshot,
    scheduleSave,
    // Adds the tabs the last run saved, in their saved order; `create` makes one tab and its entry (or nothing).
    // The saved active tab becomes active. Nothing is announced: the window page has not been told yet either.
    load(layout: SavedLayout | undefined, create: (saved: SavedTab) => { tab: any; entry: TabEntry } | undefined): void {
      const created = new Map<number, any>();
      for (const saved of layout?.tabs ?? []) {
        const made = create(saved);
        if (made) {
          entries.set(made.tab, made.entry);
          group.tabs.push(made.tab);
          created.set(saved.index, made.tab);
        }
      }
      const active = layout && layout.active >= 0 ? created.get(layout.active) : undefined;
      if (active) {
        for (const tab of group.tabs as any[]) {
          tab.isActive = tab === active;
        }
        group.activeTab = active;
      }
    },
    // The window page was (re)loaded: send every tab again, in order.
    replay(): void {
      for (const tab of [...group.tabs]) {
        entries.get(tab)?.replay();
      }
    },
    isTracked: (tab: any) => entries.has(tab),
    // Writes the layout now and ignores every later change (the tabs are about to be disposed).
    async saveLayout(): Promise<void> {
      if (frozen) {
        return;
      }
      clearTimeout(saveTimer);
      frozen = true;
      await runtime.call("layout.save", { layout: snapshot(), final: true });
    },
    dispose(): void {
      clearTimeout(saveTimer);
      tabsChanged.dispose();
      groupsChanged.dispose();
      activeChanged.dispose();
    }
  };
}

export type Tabs = ReturnType<typeof createTabs>;
