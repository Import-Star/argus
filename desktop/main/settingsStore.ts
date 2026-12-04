// User settings (userData/settings.json) and workspace settings (<folder>/.vscode/settings.json, only argus.* keys).
// Both are flat maps keyed by the full setting name, like VS Code's own files.
import fs from "node:fs";
import path from "node:path";
import { readJson, writeJsonAtomic } from "./jsonFile.ts";

export type Flat = Record<string, unknown>;

// settings.json in .vscode may hold comments and trailing commas. Returns undefined when it can't be read.
export function parseJsonc(text: string): Flat | undefined {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      out += char;
      if (char === "\\") {
        out += text[++i] ?? "";
      } else if (char === '"') {
        inString = false;
      }
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") {
        i++;
      }
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        i++;
      }
      i++;
    } else {
      out += char;
    }
  }
  try {
    const value = JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Flat) : undefined;
  } catch {
    return undefined;
  }
}

const hasComments = (text: string) => /(^|[^:"\\])\/\/|\/\*/.test(text);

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

  readUser(): Flat {
    return readJson<Flat>(this.userFile, {});
  }

  // Only argus.* keys are of interest to Argus; others in the file are left alone and not reported.
  readWorkspace(): Flat {
    const file = this.workspaceFile;
    if (!file) {
      return {};
    }
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      return {};
    }
    const parsed = parseJsonc(text) ?? {};
    return Object.fromEntries(Object.entries(parsed).filter(([key]) => key.startsWith("argus.")));
  }

  read(): { user: Flat; workspace: Flat } {
    return { user: this.readUser(), workspace: this.readWorkspace() };
  }

  // value undefined removes the key.
  update(scope: "user" | "workspace", key: string, value: unknown): { user: Flat; workspace: Flat } {
    if (scope === "user") {
      const settings = this.readUser();
      if (value === undefined) {
        delete settings[key];
      } else {
        settings[key] = value;
      }
      writeJsonAtomic(this.userFile, settings);
    } else {
      const file = this.workspaceFile;
      if (!file) {
        throw new Error("There is no folder open, so there are no workspace settings to change.");
      }
      let current: Flat = {};
      if (fs.existsSync(file)) {
        const text = fs.readFileSync(file, "utf8");
        const parsed = text.trim() === "" ? {} : parseJsonc(text);
        if (!parsed) {
          throw new Error(`${file} could not be read, so Argus did not change it.`);
        }
        if (hasComments(text)) {
          // Rewriting would drop the comments.
          throw new Error(`${file} has comments, so Argus did not change it. Edit it by hand.`);
        }
        current = parsed;
      }
      if (value === undefined) {
        delete current[key];
      } else {
        current[key] = value;
      }
      writeJsonAtomic(file, current);
    }
    return this.read();
  }
}
