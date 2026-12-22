// Writes a text file so a crash or a full disk never leaves it half written: the text goes to a temporary file in
// the same folder, which then replaces the file. Symbolic links are written through (the link stays), and the file
// keeps its permissions. When the replacement is refused (a file another program holds open on Windows), the text
// is written in place instead.
import fs from "node:fs";
import path from "node:path";

let counter = 0;

export function writeFileAtomic(file: string, text: string): void {
  let target = file;
  let mode: number | undefined;
  try {
    target = fs.realpathSync(file);
    mode = fs.statSync(target).mode & 0o7777;
  } catch {
    // a new file
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${counter++}.argus-tmp`);
  try {
    fs.writeFileSync(temp, text, { encoding: "utf8", mode });
    if (mode !== undefined) {
      fs.chmodSync(temp, mode);
    }
    try {
      fs.renameSync(temp, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") {
        throw error;
      }
      fs.writeFileSync(target, text, "utf8");
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
