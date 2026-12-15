import assert from "node:assert/strict";
import * as path from "node:path";
import { describe, it } from "node:test";
import { codeColors, colorFor, customizationRules, loadTheme, parseJsonc } from "../src/chat/themeColors.ts";

describe("parseJsonc", () => {
  it("drops comments and trailing commas but keeps // inside strings", () => {
    assert.deepEqual(parseJsonc('{\n  // note\n  "url": "https://x/*y*/", /* c */ "a": [1, 2,],\n}'), { url: "https://x/*y*/", a: [1, 2] });
  });
});

describe("colorFor", () => {
  const rules = [
    { scope: "keyword", settings: { foreground: "#111111" } },
    { scope: ["keyword.control", "storage"], settings: { foreground: "#222222" } },
    { scope: "keyword.controlled", settings: { foreground: "#333333" } },
    { scope: "source.ts keyword", settings: { foreground: "#444444" } },
    { scope: "keyword", settings: { foreground: "#555555" } }
  ];

  it("picks the longest matching selector, then the later rule", () => {
    assert.equal(colorFor(rules, "keyword.control.import"), "#222222");
    assert.equal(colorFor(rules, "keyword.operator"), "#555555");
  });

  it("matches only at a dot and skips selectors that depend on the parent scope", () => {
    assert.equal(colorFor(rules, "keywords"), undefined);
    assert.equal(colorFor([{ scope: "source.ts keyword", settings: { foreground: "#444444" } }], "keyword"), undefined);
  });
});

describe("loadTheme", () => {
  it("puts an included theme's rules first so the child's win", () => {
    const files: Record<string, string> = {
      [path.join("t", "child.json")]: '{ "include": "./base.json", "tokenColors": [{ "scope": "string", "settings": { "foreground": "#00ff00" } }] }',
      [path.join("t", "base.json")]: '{ "colors": { "editor.foreground": "#eeeeee" }, "tokenColors": [{ "scope": "string", "settings": { "foreground": "#ff0000" } }, { "scope": "comment", "settings": { "foreground": "#888888" } }] }'
    };
    const theme = loadTheme(path.join("t", "child.json"), (f) => files[f]);
    assert.deepEqual(codeColors(theme), { plain: "#eeeeee", string: "#00ff00", comment: "#888888", regexp: "#00ff00" });
  });
});

describe("customizationRules", () => {
  it("adds shorthand keys, textMateRules and the active theme's own block, theme block last", () => {
    const rules = customizationRules({
      comments: "#123456",
      textMateRules: [{ scope: "string", settings: { foreground: "#abcdef" } }],
      "[Mine]": { comments: { foreground: "#654321" } },
      "[Other]": { strings: "#000000" }
    }, "Mine");
    assert.deepEqual(codeColors({ rules }), { comment: "#654321", string: "#abcdef", regexp: "#abcdef" });
  });
});
