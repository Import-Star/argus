import * as path from "path";

export type CodeColorKey = "plain" | "keyword" | "control" | "function" | "type" | "string" | "number" | "comment" | "variable" | "regexp";
export type CodeColors = Partial<Record<CodeColorKey, string>>;

export interface TokenRule {
  scope?: string | string[];
  settings?: { foreground?: string };
}

export interface Theme {
  rules: TokenRule[];
  foreground?: string;
}

// Each colour takes the first of these TextMate scopes the theme colours; highlight.js has fewer kinds than TextMate.
const SCOPES: Record<Exclude<CodeColorKey, "plain">, string[]> = {
  keyword: ["storage.type", "keyword", "storage"],
  control: ["keyword.control", "keyword"],
  function: ["entity.name.function", "support.function"],
  type: ["entity.name.type", "support.type", "entity.name.class", "support.class"],
  string: ["string.quoted", "string"],
  number: ["constant.numeric"],
  comment: ["comment.line", "comment"],
  variable: ["variable.other.readwrite", "variable"],
  regexp: ["string.regexp"]
};

// Shorthand keys of editor.tokenColorCustomizations, and the scope each one colours.
const CUSTOMIZATION_SCOPES: Record<string, string> = {
  comments: "comment",
  strings: "string",
  keywords: "keyword",
  numbers: "constant.numeric",
  types: "entity.name.type",
  functions: "entity.name.function",
  variables: "variable"
};

export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
      }
      out += text.slice(start, i + 1);
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

function isColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{3,8}$/i.test(value);
}

// The theme file and each file it includes, parents first so the child's rules win. A .tmTheme gives no rules.
export function loadTheme(file: string, readFile: (file: string) => string, seen = new Set<string>()): Theme {
  if (seen.has(file)) return { rules: [] };
  seen.add(file);
  const json = parseJsonc(readFile(file)) as { include?: unknown; tokenColors?: unknown; colors?: Record<string, unknown> };
  const parent = typeof json.include === "string" ? loadTheme(path.join(path.dirname(file), json.include), readFile, seen) : { rules: [] };
  const own = Array.isArray(json.tokenColors) ? (json.tokenColors as TokenRule[]) : [];
  const foreground = json.colors?.["editor.foreground"];
  return { rules: [...parent.rules, ...own], foreground: isColor(foreground) ? foreground : parent.foreground };
}

// editor.tokenColorCustomizations as rules: the global ones, then those under "[<theme name>]".
export function customizationRules(customizations: unknown, themeName: string): TokenRule[] {
  if (!customizations || typeof customizations !== "object") return [];
  const all = customizations as Record<string, unknown>;
  const rules: TokenRule[] = [];
  for (const block of [all, all[`[${themeName}]`]]) {
    if (!block || typeof block !== "object") continue;
    for (const [key, value] of Object.entries(block as Record<string, unknown>)) {
      const scope = CUSTOMIZATION_SCOPES[key];
      const foreground = typeof value === "string" ? value : (value as { foreground?: unknown } | null)?.foreground;
      if (scope && isColor(foreground)) rules.push({ scope, settings: { foreground } });
    }
    const textMate = (block as { textMateRules?: unknown }).textMateRules;
    if (Array.isArray(textMate)) rules.push(...(textMate as TokenRule[]));
  }
  return rules;
}

function selectors(rule: TokenRule): string[] {
  const scope = rule.scope;
  const list = Array.isArray(scope) ? scope : typeof scope === "string" ? scope.split(",") : [];
  return list.map((s) => String(s).trim()).filter(Boolean);
}

// TextMate matching: a selector colours a scope it equals or prefixes at a dot; the longest selector wins, then the later rule.
export function colorFor(rules: TokenRule[], scope: string): string | undefined {
  let best: { depth: number; color: string } | undefined;
  for (const rule of rules) {
    const color = rule.settings?.foreground;
    if (!isColor(color)) continue;
    for (const selector of selectors(rule)) {
      if (selector.includes(" ") || (scope !== selector && !scope.startsWith(`${selector}.`))) continue;
      const depth = selector.split(".").length;
      if (!best || depth >= best.depth) best = { depth, color };
    }
  }
  return best?.color;
}

export function codeColors(theme: Theme): CodeColors {
  const colors: CodeColors = {};
  const plain = [...theme.rules].reverse().find((rule) => selectors(rule).length === 0 && isColor(rule.settings?.foreground))?.settings?.foreground ?? theme.foreground;
  if (plain) colors.plain = plain;
  for (const [key, scopes] of Object.entries(SCOPES) as [Exclude<CodeColorKey, "plain">, string[]][]) {
    for (const scope of scopes) {
      const color = colorFor(theme.rules, scope);
      if (color) {
        colors[key] = color;
        break;
      }
    }
  }
  return colors;
}
