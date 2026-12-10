// Fan-out between windows. Each window has its own extension host, but globalState, user settings and secrets are
// the app's: when one host changes them, the main process tells every OTHER host (the changing host already has the
// new value locally). Pure, so it is unit-tested with fake hosts.

export interface HostLink {
  id: string;
  // Folder of the window (undefined: no folder).
  folder?: string;
  // Sends an event to the window's extension host.
  notify(name: string, params: unknown): void;
  // The window's current settings (user plus its own workspace file).
  readSettings(): { user: Record<string, unknown>; workspace: Record<string, unknown> };
  // The window page's flat view of the same (for config.* when-clause keys).
  notifyShell?(name: string, params: unknown): void;
}

export class HostHub {
  private readonly links = new Map<string, HostLink>();

  add(link: HostLink): () => void {
    this.links.set(link.id, link);
    return () => void this.links.delete(link.id);
  }

  get size(): number {
    return this.links.size;
  }

  private others(sourceId: string | undefined): HostLink[] {
    return [...this.links.values()].filter((link) => link.id !== sourceId);
  }

  // A global memento key changed (workspace state is per window and never shared).
  stateChanged(sourceId: string, scope: "global" | "workspace", key: string, value: unknown): void {
    if (scope !== "global") {
      return;
    }
    for (const link of this.others(sourceId)) {
      link.notify("state.changed", { scope, key, value });
    }
  }

  secretsChanged(sourceId: string, key: string): void {
    for (const link of this.others(sourceId)) {
      link.notify("secrets.changed", { key });
    }
  }

  // A setting was written. A user-scope change reaches every other window; a workspace-scope change only a window
  // on the same folder (which can't exist while same-folder windows are focused instead of duplicated, but a
  // settings file shared through a parent folder is still re-read by its own watcher). Every window page also gets
  // the flat view, source included, because the page does not apply the change itself.
  settingsChanged(sourceId: string, scope: "user" | "workspace"): void {
    for (const link of this.links.values()) {
      const current = link.readSettings();
      if (link.id !== sourceId && scope === "user") {
        link.notify("settings.changed", current);
      }
      if (link.id === sourceId || scope === "user") {
        link.notifyShell?.("settings.changed", { settings: { ...current.user, ...current.workspace } });
      }
    }
  }
}
