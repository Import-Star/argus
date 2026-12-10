// What the tray shows, without Electron. The "N need you" count is read from the status bar item Argus's core
// already shows (src/providers/AttentionStatusBar.ts: "$(bell-dot) N need you · oldest ..."), which the extension
// host sends to the window page as `statusbar.set`; main reads it from that event, so the core is unchanged.

export interface StatusItemLike {
  text: string;
  visible: boolean;
}

const NEED_YOU = /^\s*(?:\$\([a-z0-9~-]+\)\s*)?(\d+)\s+need you\b/i;

// The count in a visible status bar item that reads "N need you", else 0.
export function attentionCount(items: Iterable<StatusItemLike>): number {
  for (const item of items) {
    const match = item.visible ? NEED_YOU.exec(item.text) : null;
    if (match) {
      return Number(match[1]);
    }
  }
  return 0;
}

export function trayTooltip(count: number, product = "Argus Desktop"): string {
  return count > 0 ? `${product} - ${count} need you` : product;
}

export interface TrayMenuItem {
  label?: string;
  type?: "separator";
  enabled?: boolean;
  action?: "show" | "quit" | "update";
}

// updateLabel: the "Restart to Update" item, only while an update is waiting.
export function trayMenu(count: number, updateLabel?: string): TrayMenuItem[] {
  return [
    { label: "Show Argus", action: "show" },
    { label: count > 0 ? `${count} need you` : "Nothing needs you", enabled: false },
    ...(updateLabel ? [{ label: updateLabel, action: "update" } as TrayMenuItem] : []),
    { type: "separator" },
    { label: "Quit", action: "quit" }
  ];
}
