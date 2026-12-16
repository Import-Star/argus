// Reads and writes a window's saved layout (desktop/shared/layout.ts). Once frozen (the window is closing and the
// extension is about to dispose its panels), later saves are ignored, so the panels' own disposal can't empty it.
import path from "node:path";
import { EMPTY_LAYOUT, layoutFileName, parseLayout } from "../shared/layout.ts";
import type { SavedLayout } from "../shared/layout.ts";
import { readJson, writeJsonAtomic } from "./jsonFile.ts";

export class LayoutStore {
  private readonly file: string;
  private frozen = false;

  constructor(directory: string, workspaceKey: string) {
    this.file = path.join(directory, layoutFileName(workspaceKey));
  }

  load(): SavedLayout {
    return parseLayout(readJson<unknown>(this.file, EMPTY_LAYOUT));
  }

  // Returns false when the save was refused because the store is frozen.
  save(raw: unknown, options: { final?: boolean } = {}): boolean {
    if (this.frozen) {
      return false;
    }
    writeJsonAtomic(this.file, parseLayout(raw));
    if (options.final) {
      this.frozen = true;
    }
    return true;
  }
}
