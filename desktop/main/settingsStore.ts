// User settings (userData/settings.json) and workspace settings (<folder>/.vscode/settings.json, only argus.* keys).
// Both are flat maps keyed by the full setting name, like VS Code's own files.
import fs from "node:fs";
import path from "node:path";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";

export type Flat = Record<string, unknown>;

// settings.json may hold comments and trailing commas, as in VS Code. Returns undefined when it can't be read.
export function parseJsonc(text: string): Flat | undefined {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  return errors.length === 0 && value && typeof value === "object" && !Array.isArray(value) ? (value as Flat) : undefined;
}

// Sets (or, with undefined, removes) one top-level key and leaves the rest of the text, comments included, alone.
function editText(text: string, key: string, value: unknown): string {
  const source = text.trim() === "" ? "{}" : text;
  const edits = modify(source, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } });
  const out = applyEdits(source, edits);
  return out.endsWith("\n") ? out : `${out}\n`;
}

function writeTextAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${tempCounter++}.tmp`;
  fs.writeFileSync(temp, text, "utf8");
  fs.renameSync(temp, file);
}

let tempCounter = 0;

export class SettingsStore {
  private readonly userFile: string;
  private folder: string | undefined;

  constructor(userFile: string, folder?: string) {
    this.userFile = userFile;
    this.folder = folder;
  }

  setFolder(folder: string | undefined): void {
    this.folder = folder;
  }

  get workspaceFile(): string | undefined {
    return this.folder ? path.join(this.folder, ".vscode", "settings.json") : undefined;
  }

  // A missing file is empty; a file that can't be parsed gives undefined. Comments and trailing commas are allowed.
  private readUserFile(): { settings: Flat; text: string } | undefined {
    let text: string;
    try {
      text = fs.readFileSync(this.userFile, "utf8");
    } catch {
      return { settings: {}, text: "" };
    }
    if (text.trim() === "") {
      return { settings: {}, text };
    }
    const settings = parseJsonc(text);
    return settings ? { settings, text } : undefined;
  }

  readUser(): Flat {
    return this.readUserFile()?.settings ?? {};
  }

  // Current settings, or undefined when settings.json can't be parsed (callers keep the last good values).
  readIfValid(): { user: Flat; workspace: Flat } | undefined {
    const user = this.readUserFile();
    const workspace = this.readWorkspaceFile();
    return user && workspace ? { user: user.settings, workspace: this.argusOnly(workspace.settings) } : undefined;
  }

  // A missing file is empty; a file that can't be parsed gives undefined.
  private readWorkspaceFile(): { settings: Flat; text: string } | undefined {
    const file = this.workspaceFile;
    let text = "";
    try {
      text = file ? fs.readFileSync(file, "utf8") : "";
    } catch {
      return { settings: {}, text: "" };
    }
    if (text.trim() === "") {
      return { settings: {}, text };
    }
    const settings = parseJsonc(text);
    return settings ? { settings, text } : undefined;
  }

  // Only argus.* keys are of interest to Argus; others in the file are left alone and not reported.
  private argusOnly(settings: Flat): Flat {
    return Object.fromEntries(Object.entries(settings).filter(([key]) => key.startsWith("argus.")));
  }

  readWorkspace(): Flat {
    return this.argusOnly(this.readWorkspaceFile()?.settings ?? {});
  }

  read(): { user: Flat; workspace: Flat } {
    return { user: this.readUser(), workspace: this.readWorkspace() };
  }

  // value undefined removes the key. Only that key's text changes, so comments and formatting survive.
  update(scope: "user" | "workspace", key: string, value: unknown): { user: Flat; workspace: Flat } {
    if (scope === "user") {
      const file = this.readUserFile();
      if (!file) {
        throw new Error(`${this.userFile} could not be read, so Argus did not change it.`);
      }
      writeTextAtomic(this.userFile, editText(file.text, key, value));
    } else {
      const file = this.workspaceFile;
      if (!file) {
        throw new Error("There is no folder open, so there are no workspace settings to change.");
      }
      const current = this.readWorkspaceFile();
      if (!current) {
        throw new Error(`${file} could not be read, so Argus did not change it.`);
      }
      if (value === undefined && !fs.existsSync(file)) {
        return this.read();
      }
      writeTextAtomic(file, editText(current.text, key, value));
    }
    return this.read();
  }
}
