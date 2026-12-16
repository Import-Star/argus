// Language ids (as VS Code names them) for the files Argus and its plugins open, from the file name. The window
// page picks a CodeMirror language from the id; the extension host reports it as TextDocument.languageId.
import path from "node:path";

const BY_EXTENSION: Record<string, string> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".json": "json",
  ".jsonc": "jsonc",
  ".code-workspace": "jsonc",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".sh": "shellscript",
  ".bash": "shellscript",
  ".zsh": "shellscript",
  ".py": "python",
  ".txt": "plaintext",
  ".log": "log"
};

const BY_NAME: Record<string, string> = {
  ".bashrc": "shellscript",
  ".zshrc": "shellscript",
  ".bash_profile": "shellscript",
  ".profile": "shellscript",
  "tsconfig.json": "jsonc",
  "jsconfig.json": "jsonc",
  "settings.json": "jsonc",
  "dockerfile": "dockerfile"
};

export function languageIdFor(fileName: string): string {
  const base = path.basename(fileName).toLowerCase();
  return BY_NAME[base] ?? BY_EXTENSION[path.extname(base)] ?? "plaintext";
}
