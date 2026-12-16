// What the window page can draw for an icon: a codicon (ThemeIcon, optionally with a colour). File and URI icons
// are not drawn yet (they would need the extension's media folder served to the window page).
import { ThemeColor, ThemeIcon } from "./types.ts";

export interface WireIcon {
  id: string;
  // Id of a ThemeColor ("charts.blue").
  color?: string;
}

export function wireIcon(icon: unknown): WireIcon | undefined {
  if (icon instanceof ThemeIcon) {
    return icon.color ? { id: icon.id, color: icon.color.id } : { id: icon.id };
  }
  return undefined;
}

// A colour from a StatusBarItem: a ThemeColor, or a CSS colour string.
export type WireColor = { theme: string } | { css: string };

export function wireColor(color: unknown): WireColor | undefined {
  if (color instanceof ThemeColor) {
    return { theme: color.id };
  }
  return typeof color === "string" && color ? { css: color } : undefined;
}

export function markdownOrText(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (value && typeof value === "object" && typeof (value as { value?: unknown }).value === "string") {
    return (value as { value: string }).value;
  }
  return undefined;
}
