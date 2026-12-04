// Codicons from @vscode/codicons (CC-BY-4.0, Microsoft): "$(name)" in labels, ThemeIcon in trees and pickers.
import { parseCodicons } from "../shared/codicon.ts";
import { themeColorCss } from "./colors.ts";
import { state } from "./store.ts";

export function Codicon({ id, modifier, color }: { id: string; modifier?: string; color?: string }) {
  return <span class={`codicon codicon-${id}${modifier === "spin" ? " codicon-modifier-spin" : ""}`} style={color ? { color: themeColorCss(color, state.theme === "light") } : undefined} aria-hidden="true" />;
}

// Text with $(icon) segments.
export function Label({ text }: { text: string }) {
  return (
    <>
      {parseCodicons(text).map((segment) => (segment.kind === "icon" ? <Codicon id={segment.id} modifier={segment.modifier} /> : <span>{segment.text}</span>))}
    </>
  );
}
