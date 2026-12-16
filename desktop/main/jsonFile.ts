// Small JSON files the main process owns. Writes are atomic (temp file, then rename), so a crash never leaves a
// half-written file.
import fs from "node:fs";
import path from "node:path";

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

let counter = 0;

export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${counter++}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}

// globalState / workspaceState: key to JSON value, undefined deletes.
export class StateFile {
  private readonly file: string;
  private values: Record<string, unknown>;

  constructor(file: string) {
    this.file = file;
    this.values = readJson<Record<string, unknown>>(file, {});
  }

  all(): Record<string, unknown> {
    return { ...this.values };
  }

  update(key: string, value: unknown): void {
    if (value === undefined || value === null) {
      delete this.values[key];
    } else {
      this.values[key] = value;
    }
    writeJsonAtomic(this.file, this.values);
  }
}
