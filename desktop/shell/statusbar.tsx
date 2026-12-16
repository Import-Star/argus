// The strip along the bottom: status bar items (both sides, ordered by priority) and progress shown in the window.
import { orderStatusItems } from "../shared/statusBarOrder.ts";
import { sendEvent } from "./bridge.ts";
import { themeColorCss } from "./colors.ts";
import { Codicon, Label } from "./icons.tsx";
import { toggleTerminalPanel } from "./terminal.tsx";
import { setSidebarVisible } from "./views.tsx";
import { state } from "./store.ts";
import type { StatusItem, WireColor } from "./store.ts";

const css = (color: WireColor | undefined): string | undefined => (color ? ("theme" in color ? themeColorCss(color.theme, state.theme === "light") : color.css) : undefined);

function Item({ item }: { item: StatusItem }) {
  const style = { color: css(item.color), background: css(item.backgroundColor) };
  const content = <Label text={item.text} />;
  return item.clickable ? (
    <button class="status-item clickable" style={style} title={item.tooltip} data-status={item.id} onClick={() => sendEvent("statusbar.click", { id: item.id })}>
      {content}
    </button>
  ) : (
    <span class="status-item" style={style} title={item.tooltip} data-status={item.id}>
      {content}
    </span>
  );
}

export function StatusBar() {
  const { left, right } = orderStatusItems(Object.values(state.statusItems).filter((item) => item.visible));
  const busy = state.progress.filter((entry) => entry.kind !== "notification");
  return (
    <div class="statusbar" role="status">
      <button class="status-item clickable" title="Toggle Sidebar (Ctrl+B)" onClick={() => setSidebarVisible(!state.sidebarVisible)}>
        <Codicon id={state.sidebarVisible ? "layout-sidebar-left" : "layout-sidebar-left-off"} />
      </button>
      <button class={`status-item clickable${state.terminalOpen ? " active" : ""}`} title="Toggle Terminal (Ctrl+`)" aria-label="Toggle Terminal" aria-pressed={state.terminalOpen} data-status="terminal" onClick={toggleTerminalPanel}>
        <Codicon id="terminal" />
      </button>
      {busy.map((entry) => (
        <span class="status-item" key={entry.id} title={entry.title}>
          <Codicon id="sync" modifier="spin" />
          <span>{[entry.title, entry.message].filter(Boolean).join(": ")}</span>
        </span>
      ))}
      {left.map((item) => (
        <Item key={item.id} item={item} />
      ))}
      <div class="spacer" />
      {right.map((item) => (
        <Item key={item.id} item={item} />
      ))}
    </div>
  );
}
