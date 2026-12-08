// User settings (userData/settings.json) and workspace settings (<folder>/.vscode/settings.json, only argus.* keys).
// Both are flat maps keyed by the full setting name, like VS Code's own files.
import fs from "node:fs";
import path from "node:path";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { editWorkspaceSetting, parseWorkspaceFile } from "../shared/workspaceFile.ts";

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

export interface SettingsSnapshot {
  user: Flat;
  workspace: Flat;
  // Only in a window on a .code-workspace file: each folder's own <folder>/.vscode/settings.json, by folder path.
  folders?: Record<string, Flat>;
}

export type SettingsScope = "user" | "workspace" | "folder";

// Where a window's "workspace" settings live: the .vscode/settings.json of its one folder, or the "settings" key of
// its .code-workspace file (then each folder's own settings file only answers folder-scoped reads).
export class SettingsStore {
  private readonly userFile: string;
  private folder: string | undefined;
  private codeWorkspace: string | undefined;
  private folders: string[];

  constructor(userFile: string, folder?: string, codeWorkspace?: string, folders: string[] = []) {
    this.userFile = userFile;
    this.folder = folder;
    this.codeWorkspace = codeWorkspace;
    this.folders = folders;
  }

  setFolder(folder: string | undefined): void {
    this.folder = folder;
  }

  // The window is on a workspace file now (or, with undefined, on its single folder again).
  setWorkspace(codeWorkspace: string | undefined, folders: string[]): void {
    this.codeWorkspace = codeWorkspace;
    this.folders = folders;
    this.folder = codeWorkspace ? undefined : folders[0];
  }

  // The file the workspace scope reads and writes.
  get workspaceFile(): string | undefined {
    return this.codeWorkspace ?? (this.folder ? path.join(this.folder, ".vscode", "settings.json") : undefined);
  }

  // The settings files of the folders of a workspace (none for a single folder: its file is the workspace file there).
  get folderFiles(): string[] {
    return this.codeWorkspace ? this.folders.map((folder) => path.join(folder, ".vscode", "settings.json")) : [];
  }

  // A missing file is empty; a file that can't be parsed gives undefined. Comments and trailing commas are allowed.
  private readJsoncFile(file: string | undefined): { settings: Flat; text: string } | undefined {
    let text = "";
    try {
      text = file ? fs.readFileSync(file, "utf8") : "";
    } catch (error) {
      // Only a missing file is empty; one that cannot be read (locked, no permission) must not be overwritten.
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? { settings: {}, text: "" } : undefined;
    }
    if (text.trim() === "") {
      return { settings: {}, text };
    }
    const settings = parseJsonc(text);
    return settings ? { settings, text } : undefined;
  }

  readUser(): Flat {
    return this.readJsoncFile(this.userFile)?.settings ?? {};
  }

  // Current settings, or undefined when a settings file can't be parsed (callers keep the last good values).
  readIfValid(): SettingsSnapshot | undefined {
    const user = this.readJsoncFile(this.userFile);
    const workspace = this.readWorkspaceFile();
    if (!user || !workspace) {
      return undefined;
    }
    const snapshot: SettingsSnapshot = { user: user.settings, workspace: this.argusOnly(workspace.settings) };
    if (this.codeWorkspace) {
      snapshot.folders = {};
      for (const folder of this.folders) {
        const own = this.readJsoncFile(path.join(folder, ".vscode", "settings.json"));
        if (!own) {
          return undefined;
        }
        snapshot.folders[folder] = this.argusOnly(own.settings);
      }
    }
    return snapshot;
  }

  // A missing file is empty; a file that can't be parsed gives undefined. In a .code-workspace it is the "settings" key.
  private readWorkspaceFile(): { settings: Flat; text: string } | undefined {
    if (!this.codeWorkspace) {
      return this.readJsoncFile(this.workspaceFile);
    }
    let text = "";
    try {
      text = fs.readFileSync(this.codeWorkspace, "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? { settings: {}, text: "" } : undefined;
    }
    if (text.trim() === "") {
      return { settings: {}, text };
    }
    const parsed = parseWorkspaceFile(text, this.codeWorkspace);
    return parsed ? { settings: parsed.settings, text } : undefined;
  }

  // Only argus.* keys are of interest to Argus; others in the file are left alone and not reported.
  private argusOnly(settings: Flat): Flat {
    return Object.fromEntries(Object.entries(settings).filter(([key]) => key.startsWith("argus.")));
  }

  readWorkspace(): Flat {
    return this.argusOnly(this.readWorkspaceFile()?.settings ?? {});
  }

  read(): SettingsSnapshot {
    return this.readIfValid() ?? { user: this.readUser(), workspace: this.readWorkspace() };
  }

  // value undefined removes the key. Only that key's text changes, so comments and formatting survive. Scope "folder"
  // is one folder of a workspace (its .vscode/settings.json).
  update(scope: SettingsScope, key: string, value: unknown, folder?: string): SettingsSnapshot {
    if (scope === "user") {
      const file = this.readJsoncFile(this.userFile);
      if (!file) {
        throw new Error(`${this.userFile} could not be read, so Argus did not change it.`);
      }
      writeTextAtomic(this.userFile, editText(file.text, key, value));
    } else if (scope === "folder") {
      const target = folder ? this.folders.find((own) => own === folder) : undefined;
      if (!target) {
        throw new Error("That folder is not part of this window, so its settings were not changed.");
      }
      const file = path.join(target, ".vscode", "settings.json");
      const current = this.readJsoncFile(file);
      if (!current) {
        throw new Error(`${file} could not be read, so Argus did not change it.`);
      }
      if (value === undefined && !fs.existsSync(file)) {
        return this.read();
      }
      writeTextAtomic(file, editText(current.text, key, value));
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
      writeTextAtomic(file, this.codeWorkspace ? editWorkspaceSetting(current.text, key, value) : editText(current.text, key, value));
    }
    return this.read();
  }
}
