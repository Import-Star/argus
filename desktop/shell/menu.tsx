// A small pop-up menu at a point (tree item right-click, the "..." of a view title).
import type { MenuEntry } from "../shared/menus.ts";
import { changed, state } from "./store.ts";

export function openMenu(x: number, y: number, groups: MenuEntry[][], run: (entry: MenuEntry) => void): void {
  if (groups.length === 0) {
    return;
  }
  state.menu = { x, y, groups, run };
  changed();
}

export function closeMenu(): void {
  if (state.menu) {
    state.menu = undefined;
    changed();
  }
}

export function PopupMenuView() {
  const menu = state.menu;
  if (!menu) {
    return null;
  }
  // Keep it on screen.
  const left = Math.min(menu.x, window.innerWidth - 240);
  const top = Math.min(menu.y, window.innerHeight - 24 * (menu.groups.flat().length + menu.groups.length) - 16);
  return (
    <div class="menu-backdrop" onMouseDown={closeMenu} onContextMenu={(event) => { event.preventDefault(); closeMenu(); }}>
      <div class="menu" role="menu" style={{ left: `${Math.max(4, left)}px`, top: `${Math.max(4, top)}px` }} onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}>
        {menu.groups.map((group, index) => (
          <div class="menu-group" key={index}>
            {group.map((entry) => (
              <button
                class="menu-item"
                role="menuitem"
                onClick={() => {
                  closeMenu();
                  menu.run(entry);
                }}
              >
                {entry.title}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
