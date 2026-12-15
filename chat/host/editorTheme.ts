import { readFileSync } from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { codeColors, customizationRules, loadTheme, type CodeColors } from "../../src/chat/themeColors";

// workbench.colorTheme holds a theme's id, or its label when it has none.
function themeFile(name: string): string | undefined {
  for (const extension of vscode.extensions.all) {
    const themes = extension.packageJSON?.contributes?.themes;
    if (!Array.isArray(themes)) continue;
    const theme = themes.find((t: { id?: string; label?: string; path?: string }) => (t.id ?? t.label) === name && typeof t.path === "string");
    if (theme) return path.join(extension.extensionPath, theme.path);
  }
  return undefined;
}

// Null keeps the chat's built-in Dark+/Light+ colours: no theme file found, or one that can't be read.
export function editorCodeColors(): CodeColors | null {
  const name = vscode.workspace.getConfiguration("workbench").get<string>("colorTheme") ?? "";
  const file = themeFile(name);
  if (!file) return null;
  try {
    const theme = loadTheme(file, (f) => readFileSync(f, "utf8"));
    const customizations = vscode.workspace.getConfiguration("editor").get("tokenColorCustomizations");
    theme.rules.push(...customizationRules(customizations, name));
    return codeColors(theme);
  } catch {
    return null;
  }
}

export function affectsCodeColors(event: vscode.ConfigurationChangeEvent): boolean {
  return event.affectsConfiguration("workbench.colorTheme") || event.affectsConfiguration("editor.tokenColorCustomizations");
}
