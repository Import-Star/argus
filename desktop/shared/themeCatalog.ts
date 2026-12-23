// The named themes: each built-in theme (16 ANSI colours and a few more) turned into the variables Argus's pages
// read, the terminal's colours and the editor's code colours. Text colours are moved towards black or white where a
// theme's own would be hard to read. Used by the main process and the extension host; the window page gets the result.
import { BUILTIN_THEMES } from "./builtinThemes.ts";
import { defaultTheme, themeVariables } from "./theme.ts";
import type { Theme, ThemeKind } from "./theme.ts";

export const THEME_NAMES: readonly string[] = Object.keys(BUILTIN_THEMES);

type Rgb = [number, number, number];
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

const parse = (hex: string): Rgb => [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
const css = (colour: Rgb): string => `#${colour.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
const mix = (a: Rgb, b: Rgb, amount: number): Rgb => a.map((part, i) => Math.round(part + (b[i] - part) * amount)) as Rgb;

function luminance(colour: Rgb): number {
  const [r, g, b] = colour.map((part) => {
    const c = part / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: Rgb | string, b: Rgb | string): number {
  const [one, two] = [a, b].map((colour) => luminance(typeof colour === "string" ? parse(colour.replace("#", "")) : colour));
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

// Black or white, whichever reads better on this background.
const ink = (background: Rgb): Rgb => (contrast(BLACK, background) > contrast(WHITE, background) ? BLACK : WHITE);

// The colour, moved towards black or white only as far as it takes to reach the ratio on the background.
function legible(colour: Rgb, background: Rgb, ratio: number): Rgb {
  const target = ink(background);
  for (let step = 0; step <= 20; step++) {
    const next = mix(colour, target, step / 20);
    if (contrast(next, background) >= ratio) {
      return next;
    }
  }
  return target;
}

function build(name: string, row: string): Theme {
  const [bg, fg, cursor, cursorText, selection, selectionText, ...ansi] = row.split(" ").map(parse);
  const kind: ThemeKind = ink(bg) === WHITE ? "dark" : "light";
  const dark = kind === "dark";

  const sidebar = mix(bg, BLACK, dark ? 0.15 : 0.035);
  const widget = mix(bg, fg, 0.04);
  const input = mix(bg, fg, 0.08);
  const hover = mix(bg, fg, 0.07);
  const border = mix(bg, fg, 0.15);
  const text = legible(fg, input, 4.5);
  const muted = legible(mix(text, bg, 0.25), widget, 4.5);
  const accent = legible(ansi[4], bg, 3);
  const onAccent = ink(accent);
  const link = legible(ansi[4], widget, 4.5);
  const selected = mix(bg, accent, 0.3);
  const onSelected = legible(fg, selected, 4.5);
  const warning = mix(bg, ansi[3], 0.18);
  const [red, green, yellow, blue] = [1, 2, 3, 4].map((i) => legible(ansi[i], bg, 3));
  const alpha = (colour: Rgb, amount: string) => `${css(colour)}${amount}`;

  const vars: Record<string, string> = {
    ...themeVariables(kind),
    "--vscode-badge-background": css(border),
    "--vscode-badge-foreground": css(legible(fg, border, 4.5)),
    "--vscode-button-background": css(accent),
    "--vscode-button-foreground": css(onAccent),
    "--vscode-button-hoverBackground": css(mix(accent, onAccent === WHITE ? BLACK : WHITE, 0.12)),
    "--vscode-charts-blue": css(blue),
    "--vscode-charts-green": css(green),
    "--vscode-charts-yellow": css(yellow),
    "--vscode-descriptionForeground": css(muted),
    "--vscode-diffEditor-insertedLineBackground": alpha(ansi[2], "33"),
    "--vscode-diffEditor-removedLineBackground": alpha(ansi[1], "33"),
    "--vscode-disabledForeground": alpha(text, "66"),
    "--vscode-dropdown-background": css(input),
    "--vscode-dropdown-foreground": css(text),
    "--vscode-editor-background": css(bg),
    "--vscode-editor-foreground": css(text),
    "--vscode-editor-findMatchBackground": alpha(ansi[3], "80"),
    "--vscode-editor-findMatchHighlightBackground": alpha(ansi[3], "40"),
    "--vscode-editorWidget-background": css(widget),
    "--vscode-errorForeground": css(red),
    "--vscode-focusBorder": css(accent),
    "--vscode-foreground": css(text),
    "--vscode-input-background": css(input),
    "--vscode-input-border": css(border),
    "--vscode-input-foreground": css(text),
    "--vscode-inputValidation-warningBackground": css(warning),
    "--vscode-inputValidation-warningForeground": css(legible(fg, warning, 4.5)),
    "--vscode-list-activeSelectionBackground": css(selected),
    "--vscode-list-activeSelectionForeground": css(onSelected),
    "--vscode-list-highlightForeground": css(link),
    "--vscode-list-hoverBackground": css(hover),
    "--vscode-panel-border": css(border),
    "--vscode-quickInput-background": css(widget),
    "--vscode-quickInput-foreground": css(text),
    "--vscode-quickInputList-focusBackground": css(selected),
    "--vscode-quickInputList-focusForeground": css(onSelected),
    "--vscode-sideBar-background": css(sidebar),
    "--vscode-testing-iconPassed": css(green),
    "--vscode-textLink-activeForeground": css(link),
    "--vscode-textLink-foreground": css(link),
    "--vscode-textPreformat-background": css(input),
    "--vscode-textPreformat-foreground": css(text),
    "--vscode-widget-border": css(border)
  };

  const code = (colour: Rgb) => css(legible(colour, bg, 3));
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
  const terminal: Record<string, string> = {
    background: css(bg),
    foreground: css(fg),
    cursor: css(cursor),
    cursorAccent: css(cursorText),
    selectionBackground: css(selection),
    selectionForeground: css(selectionText)
  };
  names.forEach((colour, i) => {
    terminal[colour] = css(ansi[i]);
    terminal[`bright${colour[0].toUpperCase()}${colour.slice(1)}`] = css(ansi[i + 8]);
  });

  return {
    name,
    kind,
    vars,
    terminal,
    code: {
      keyword: code(ansi[4]),
      string: code(ansi[2]),
      number: code(ansi[3]),
      comment: css(legible(mix(fg, bg, 0.45), bg, 3)),
      type: code(ansi[6]),
      fn: code(ansi[11]),
      prop: code(ansi[14]),
      heading: code(ansi[4]),
      link: css(link),
      meta: code(ansi[5])
    }
  };
}

// The theme for the argus.desktop.theme setting: a built-in theme by name, else Dark or Light Modern by the OS.
export function resolveTheme(setting: unknown, systemDark: boolean): Theme {
  const name = typeof setting === "string" ? setting : "";
  return Object.hasOwn(BUILTIN_THEMES, name) ? build(name, BUILTIN_THEMES[name]) : defaultTheme(systemDark ? "dark" : "light");
}
