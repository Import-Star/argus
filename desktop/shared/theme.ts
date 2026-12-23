// The --vscode-* variables Argus's pages read (everything in media/, chat/webview/, plugins/*/media and the
// html widget), with the values of VS Code's Dark Modern and Light Modern themes (MIT). A test fails when a page
// starts using a variable that isn't here.
export type ThemeKind = "dark" | "light";

export interface CodeColours {
  keyword: string;
  string: string;
  number: string;
  comment: string;
  type: string;
  fn: string;
  prop: string;
  heading: string;
  link: string;
  meta: string;
}

// Everything a window draws itself with. name is empty for the default, which follows the OS.
export interface Theme {
  name: string;
  kind: ThemeKind;
  vars: Record<string, string>;
  // xterm.js ITheme.
  terminal: Record<string, string>;
  code: CodeColours;
}

const DEFAULT_TERMINAL: Record<ThemeKind, Record<string, string>> = {
  dark: { background: "#1f1f1f", foreground: "#cccccc", cursor: "#cccccc", cursorAccent: "#1f1f1f", selectionBackground: "#264f78" },
  light: { background: "#ffffff", foreground: "#3b3b3b", cursor: "#3b3b3b", cursorAccent: "#ffffff", selectionBackground: "#add6ff" }
};

const DEFAULT_CODE: Record<ThemeKind, CodeColours> = {
  dark: { keyword: "#569cd6", string: "#ce9178", number: "#b5cea8", comment: "#6a9955", type: "#4ec9b0", fn: "#dcdcaa", prop: "#9cdcfe", heading: "#569cd6", link: "#4daafc", meta: "#c586c0" },
  light: { keyword: "#0000ff", string: "#a31515", number: "#098658", comment: "#008000", type: "#267f99", fn: "#795e26", prop: "#001080", heading: "#800000", link: "#005fb8", meta: "#af00db" }
};

const common: Record<string, string> = {
  "--vscode-font-family": '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Ubuntu, sans-serif',
  "--vscode-font-size": "13px",
  "--vscode-editor-font-family": '"Cascadia Code", Menlo, Monaco, Consolas, "Courier New", monospace'
};

const dark: Record<string, string> = {
  ...common,
  "--vscode-badge-background": "#616161",
  "--vscode-badge-foreground": "#f8f8f8",
  "--vscode-button-background": "#0078d4",
  "--vscode-button-foreground": "#ffffff",
  "--vscode-button-hoverBackground": "#026ec1",
  "--vscode-contrastActiveBorder": "transparent",
  "--vscode-contrastBorder": "transparent",
  "--vscode-charts-blue": "#3794ff",
  "--vscode-charts-green": "#89d185",
  "--vscode-charts-yellow": "#cca700",
  "--vscode-descriptionForeground": "#9d9d9d",
  "--vscode-diffEditor-insertedLineBackground": "rgba(155, 185, 85, 0.2)",
  "--vscode-diffEditor-removedLineBackground": "rgba(255, 0, 0, 0.2)",
  "--vscode-disabledForeground": "rgba(204, 204, 204, 0.38)",
  "--vscode-dropdown-background": "#313131",
  "--vscode-dropdown-foreground": "#cccccc",
  "--vscode-editor-background": "#1f1f1f",
  "--vscode-editor-foreground": "#cccccc",
  "--vscode-editor-findMatchBackground": "#9e6a03",
  "--vscode-editor-findMatchHighlightBackground": "rgba(234, 92, 0, 0.33)",
  "--vscode-editorWidget-background": "#202020",
  "--vscode-errorForeground": "#f85149",
  "--vscode-focusBorder": "#0078d4",
  "--vscode-foreground": "#cccccc",
  "--vscode-input-background": "#313131",
  "--vscode-input-border": "#3c3c3c",
  "--vscode-input-foreground": "#cccccc",
  "--vscode-inputValidation-warningBackground": "#352a05",
  "--vscode-inputValidation-warningForeground": "#cccccc",
  "--vscode-list-activeSelectionBackground": "#04395e",
  "--vscode-list-activeSelectionForeground": "#ffffff",
  "--vscode-list-highlightForeground": "#2aaaff",
  "--vscode-list-hoverBackground": "#2a2d2e",
  "--vscode-panel-border": "#2b2b2b",
  "--vscode-quickInput-background": "#222222",
  "--vscode-quickInput-foreground": "#cccccc",
  "--vscode-quickInputList-focusBackground": "#04395e",
  "--vscode-quickInputList-focusForeground": "#ffffff",
  "--vscode-sideBar-background": "#181818",
  "--vscode-testing-iconPassed": "#73c991",
  "--vscode-textLink-activeForeground": "#4daafc",
  "--vscode-textLink-foreground": "#4daafc",
  "--vscode-textPreformat-background": "#3c3c3c",
  "--vscode-textPreformat-foreground": "#d0d0d0",
  "--vscode-widget-border": "#313131",
  "--vscode-widget-shadow": "rgba(0, 0, 0, 0.36)"
};

const light: Record<string, string> = {
  ...common,
  "--vscode-badge-background": "#cccccc",
  "--vscode-badge-foreground": "#3b3b3b",
  "--vscode-button-background": "#005fb8",
  "--vscode-button-foreground": "#ffffff",
  "--vscode-button-hoverBackground": "#0258a8",
  "--vscode-contrastActiveBorder": "transparent",
  "--vscode-contrastBorder": "transparent",
  "--vscode-charts-blue": "#1a85ff",
  "--vscode-charts-green": "#388a34",
  "--vscode-charts-yellow": "#bf8803",
  "--vscode-descriptionForeground": "#3b3b3b",
  "--vscode-diffEditor-insertedLineBackground": "rgba(155, 185, 85, 0.2)",
  "--vscode-diffEditor-removedLineBackground": "rgba(255, 0, 0, 0.2)",
  "--vscode-disabledForeground": "rgba(97, 97, 97, 0.5)",
  "--vscode-dropdown-background": "#ffffff",
  "--vscode-dropdown-foreground": "#3b3b3b",
  "--vscode-editor-background": "#ffffff",
  "--vscode-editor-foreground": "#3b3b3b",
  "--vscode-editor-findMatchBackground": "#a8ac94",
  "--vscode-editor-findMatchHighlightBackground": "rgba(234, 92, 0, 0.33)",
  "--vscode-editorWidget-background": "#f8f8f8",
  "--vscode-errorForeground": "#f85149",
  "--vscode-focusBorder": "#005fb8",
  "--vscode-foreground": "#3b3b3b",
  "--vscode-input-background": "#ffffff",
  "--vscode-input-border": "#cecece",
  "--vscode-input-foreground": "#3b3b3b",
  "--vscode-inputValidation-warningBackground": "#f6f5d2",
  "--vscode-inputValidation-warningForeground": "#3b3b3b",
  "--vscode-list-activeSelectionBackground": "#e8e8e8",
  "--vscode-list-activeSelectionForeground": "#000000",
  "--vscode-list-highlightForeground": "#0066bf",
  "--vscode-list-hoverBackground": "#f2f2f2",
  "--vscode-panel-border": "#e5e5e5",
  "--vscode-quickInput-background": "#f8f8f8",
  "--vscode-quickInput-foreground": "#3b3b3b",
  "--vscode-quickInputList-focusBackground": "#e8e8e8",
  "--vscode-quickInputList-focusForeground": "#000000",
  "--vscode-sideBar-background": "#f8f8f8",
  "--vscode-testing-iconPassed": "#388a34",
  "--vscode-textLink-activeForeground": "#005fb8",
  "--vscode-textLink-foreground": "#005fb8",
  "--vscode-textPreformat-background": "rgba(0, 0, 0, 0.12)",
  "--vscode-textPreformat-foreground": "#3b3b3b",
  "--vscode-widget-border": "#e5e5e5",
  "--vscode-widget-shadow": "rgba(0, 0, 0, 0.16)"
};

export function themeVariables(kind: ThemeKind): Record<string, string> {
  return { ...(kind === "light" ? light : dark) };
}

export const THEME_VARIABLE_NAMES = Object.keys(dark);

export function defaultTheme(kind: ThemeKind): Theme {
  return { name: "", kind, vars: themeVariables(kind), terminal: { ...DEFAULT_TERMINAL[kind] }, code: DEFAULT_CODE[kind] };
}
