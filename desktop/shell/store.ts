// The window page's state, with a change notification the Preact app subscribes to.
import { themeVariables } from "../shared/theme.ts";
import type { ThemeKind } from "../shared/theme.ts";

export interface PanelState {
  id: string;
  viewType: string;
  title: string;
  retain: boolean;
  // URL of the page once the extension has set its html.
  src: string | undefined;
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

export interface ShellState {
  panels: PanelState[];
  active: string;
  toasts: Toast[];
  logs: Record<string, string>;
  logChannel: string | undefined;
  theme: ThemeKind;
}

export const state: ShellState = { panels: [], active: LOGS_TAB, toasts: [], logs: {}, logChannel: undefined, theme: "dark" };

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

export function applyTheme(kind: ThemeKind): void {
  state.theme = kind;
  const root = document.documentElement;
  for (const [name, value] of Object.entries(themeVariables(kind))) {
    root.style.setProperty(name, value);
  }
  root.style.colorScheme = kind;
  for (const target of [root, document.body]) {
    target?.classList.remove("vscode-dark", "vscode-light");
    target?.classList.add(kind === "light" ? "vscode-light" : "vscode-dark");
  }
}
