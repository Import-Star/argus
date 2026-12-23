import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultTheme, THEME_VARIABLE_NAMES } from "../desktop/shared/theme.ts";
import { contrast, resolveTheme, THEME_NAMES } from "../desktop/shared/themeCatalog.ts";

// Text and the background it is drawn on. The colours come from 400-odd palettes, some barely readable themselves.
const PAIRS = [
  ["foreground", "editor-background"],
  ["foreground", "sideBar-background"],
  ["input-foreground", "input-background"],
  ["descriptionForeground", "editor-background"],
  ["button-foreground", "button-background"],
  ["badge-foreground", "badge-background"],
  ["list-activeSelectionForeground", "list-activeSelectionBackground"],
  ["textLink-foreground", "editor-background"]
];

describe("desktop themes", () => {
  it("gives every theme all the variables, with readable text", () => {
    const poor: string[] = [];
    for (const name of THEME_NAMES) {
      const theme = resolveTheme(name, true);
      assert.equal(theme.name, name);
      assert.deepEqual(Object.keys(theme.vars).sort(), [...THEME_VARIABLE_NAMES].sort(), name);
      for (const [text, background] of PAIRS) {
        const ratio = contrast(theme.vars[`--vscode-${text}`], theme.vars[`--vscode-${background}`]);
        if (ratio < 4) {
          poor.push(`${name}: ${text} on ${background} ${ratio.toFixed(1)}`);
        }
      }
    }
    assert.deepEqual(poor, []);
  });

  it("follows the OS without a theme, or with one it doesn't know", () => {
    assert.deepEqual(resolveTheme("", false), defaultTheme("light"));
    assert.deepEqual(resolveTheme("No Such Theme", true), defaultTheme("dark"));
    assert.deepEqual(resolveTheme("toString", true), defaultTheme("dark"));
  });
});
