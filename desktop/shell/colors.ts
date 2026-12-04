// A vscode.ThemeColor id as a CSS colour: the --vscode-* variable when the page has it, else a fallback for the
// few ids Argus uses.
const FALLBACK: Record<string, [dark: string, light: string]> = {
  "notificationsWarningIcon.foreground": ["#cca700", "#bf8803"],
  "notificationsErrorIcon.foreground": ["#f85149", "#e51400"],
  "statusBarItem.errorBackground": ["#c72e0f", "#c72e0f"],
  "statusBarItem.warningBackground": ["#7a6400", "#725102"],
  "statusBarItem.errorForeground": ["#ffffff", "#ffffff"],
  "statusBarItem.warningForeground": ["#ffffff", "#ffffff"],
  "charts.blue": ["#3794ff", "#1a85ff"],
  "charts.green": ["#89d185", "#388a34"],
  "charts.yellow": ["#cca700", "#bf8803"],
  "charts.red": ["#f14c4c", "#e51400"],
  "charts.orange": ["#d18616", "#d18616"],
  "disabledForeground": ["#868686", "#616161"]
};

export function themeColorCss(id: string, light: boolean): string {
  const fallback = FALLBACK[id]?.[light ? 1 : 0];
  return `var(--vscode-${id.replace(/\./g, "-")}${fallback ? `, ${fallback}` : ""})`;
}
