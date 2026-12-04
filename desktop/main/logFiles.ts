// Output channels: appended to userData/logs/<channel>.log, and kept in memory (the tail) for the Logs tab.
import fs from "node:fs";
import path from "node:path";

const MAX_BUFFER = 200_000;

export function logFileName(channel: string): string {
  const safe = channel.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "channel";
  return `${safe}.log`;
}

export class LogFiles {
  private readonly dir: string;
  private readonly buffers = new Map<string, string>();

  constructor(dir: string) {
    this.dir = dir;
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
        fs.appendFileSync(file, text);
      } else {
        fs.writeFileSync(file, text);
      }
    } catch {
      // A log that can't be written must not break the app.
    }
  }
}
