// Output channels: appended to userData/logs/<channel>.log, and kept in memory (the tail) for the Logs tab.
import fs from "node:fs";
import path from "node:path";

const MAX_BUFFER = 200_000;
// A channel's file is capped: at this size it moves to <name>.log.1 (replacing the last one) and starts again.
export const MAX_LOG_BYTES = 5 * 1024 * 1024;

export function logFileName(channel: string): string {
  const safe = channel.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "channel";
  return `${safe}.log`;
}

export class LogFiles {
  private dir: string;
  private readonly buffers = new Map<string, string>();

  private readonly maxBytes: number;
  private readonly sizes = new Map<string, number>();

  constructor(dir: string, maxBytes = MAX_LOG_BYTES) {
    this.dir = dir;
    this.maxBytes = maxBytes;
  }

  // The logs continue in another folder (the window moved to a workspace): what is there is copied over first.
  moveTo(dir: string): void {
    if (dir === this.dir) {
      return;
    }
    try {
      if (fs.existsSync(this.dir) && !fs.existsSync(dir)) {
        fs.cpSync(this.dir, dir, { recursive: true });
      }
    } catch {
      // The history stays where it was; new lines go to the new folder.
    }
    this.dir = dir;
    this.sizes.clear();
  }

  append(channel: string, text: string): void {
    this.buffers.set(channel, this.trim((this.buffers.get(channel) ?? "") + text));
    this.write(channel, text, true);
  }

  replace(channel: string, text: string): void {
    this.buffers.set(channel, this.trim(text));
    this.write(channel, text, false);
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.buffers);
  }

  private trim(text: string): string {
    return text.length > MAX_BUFFER ? text.slice(text.length - MAX_BUFFER) : text;
  }

  private write(channel: string, text: string, append: boolean): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const file = path.join(this.dir, logFileName(channel));
      if (append) {
        let size = this.sizes.get(file) ?? (fs.existsSync(file) ? fs.statSync(file).size : 0);
        if (size > 0 && size + Buffer.byteLength(text) > this.maxBytes) {
          fs.renameSync(file, `${file}.1`);
          size = 0;
        }
        fs.appendFileSync(file, text);
        this.sizes.set(file, size + Buffer.byteLength(text));
      } else {
        fs.writeFileSync(file, text);
        this.sizes.set(file, Buffer.byteLength(text));
      }
    } catch {
      // A log that can't be written must not break the app.
    }
  }
}
