import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export const INDEX = "MEMORY.md";
// Claude Code loads the first 200 lines or 25KB of MEMORY.md, whichever comes first, and drops the rest.
export const INDEX_MAX_LINES = 200;
export const INDEX_MAX_BYTES = 25 * 1024;

export interface MemoryProject {
  id: string; // the folder name under the projects folder
  label: string; // the folder Claude Code ran in, when a transcript says; otherwise the folder name
  dir: string; // the memory folder
  count: number;
}

export interface MemoryFile {
  file: string;
  name: string;
  description: string;
  type: string;
  modified: number;
}

export interface IndexProblem {
  kind: "missing-file" | "not-indexed" | "too-long";
  text: string;
  file?: string;
}

export interface ProjectMemory {
  files: MemoryFile[];
  problems: IndexProblem[];
  hasIndex: boolean;
}

export function defaultProjectsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
}

function topicFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(".md") && name !== INDEX);
  } catch {
    return [];
  }
}

// The project folder name replaces every non-alphanumeric character with "-", so it can't be turned back into a
// path. A transcript in the project folder records the real one.
function projectLabel(projectDir: string, fallback: string): string {
  try {
    const transcripts = fs
      .readdirSync(projectDir)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => path.join(projectDir, name));
    for (const file of transcripts) {
      const fd = fs.openSync(file, "r");
      try {
        const buffer = Buffer.alloc(64 * 1024);
        const head = buffer.toString("utf8", 0, fs.readSync(fd, buffer, 0, buffer.length, 0));
        const match = /"cwd":("(?:[^"\\]|\\.)*")/.exec(head);
        if (match) {
          return JSON.parse(match[1]) as string;
        }
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    // No readable transcript: fall back to the folder name.
  }
  return fallback;
}

export function listProjects(projectsDir: string): MemoryProject[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const projects: MemoryProject[] = [];
  for (const entry of entries) {
    const dir = path.join(projectsDir, entry.name, "memory");
    const count = entry.isDirectory() ? topicFiles(dir).length : 0;
    if (count > 0 || fs.existsSync(path.join(dir, INDEX))) {
      projects.push({ id: entry.name, label: projectLabel(path.join(projectsDir, entry.name), entry.name), dir, count });
    }
  }
  return projects.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

// Reads the YAML front matter Claude Code writes. Flat "key: value" lines at any depth, first match wins, which
// covers both top-level `type:` and `type:` under `metadata:`.
export function parseFrontMatter(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const fields: Record<string, string> = {};
  for (const line of match ? match[1].split(/\r?\n/) : []) {
    const field = /^\s*([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (field && field[2] && !(field[1] in fields)) {
      fields[field[1]] = field[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return fields;
}

// Relative .md targets of markdown links on each line of the index, with the line number (0-based).
export function indexLinks(index: string): { file: string; line: number }[] {
  const links: { file: string; line: number }[] = [];
  index.split(/\r?\n/).forEach((text, line) => {
    for (const match of text.matchAll(/\]\(([^)\s]+\.md)\)/g)) {
      if (!/^[a-z]+:/i.test(match[1])) {
        links.push({ file: decodeURIComponent(match[1]).replace(/^\.\//, ""), line });
      }
    }
  });
  return links;
}

export function removeFromIndex(index: string, file: string): string {
  const drop = new Set(indexLinks(index).filter((link) => link.file === file).map((link) => link.line));
  const eol = index.includes("\r\n") ? "\r\n" : "\n";
  return index.split(/\r?\n/).filter((_, line) => !drop.has(line)).join(eol);
}

export function readProject(dir: string): ProjectMemory {
  const indexPath = path.join(dir, INDEX);
  const hasIndex = fs.existsSync(indexPath);
  const index = hasIndex ? fs.readFileSync(indexPath, "utf8") : "";
  const files = topicFiles(dir).map((file): MemoryFile => {
    const full = path.join(dir, file);
    const fields = parseFrontMatter(fs.readFileSync(full, "utf8"));
    const modified = Date.parse(fields.modified ?? "");
    return {
      file,
      name: fields.name || file.replace(/\.md$/, ""),
      description: fields.description ?? "",
      type: fields.type ?? "",
      modified: Number.isNaN(modified) ? fs.statSync(full).mtimeMs : modified
    };
  });
  files.sort((a, b) => b.modified - a.modified);

  const problems: IndexProblem[] = [];
  const lines = index ? index.split(/\r?\n/).length : 0;
  const bytes = Buffer.byteLength(index);
  if (lines > INDEX_MAX_LINES || bytes > INDEX_MAX_BYTES) {
    problems.push({
      kind: "too-long",
      text: `${INDEX} is ${lines} lines and ${Math.ceil(bytes / 1024)}KB. Claude Code only loads the first ${INDEX_MAX_LINES} lines or ${INDEX_MAX_BYTES / 1024}KB, so the entries past that are never seen.`
    });
  }
  const links = indexLinks(index);
  const linked = new Set(links.map((link) => link.file));
  const present = new Set(files.map((file) => file.file));
  for (const file of new Set(links.filter((link) => !present.has(link.file)).map((link) => link.file))) {
    problems.push({ kind: "missing-file", file, text: `${INDEX} links to ${file}, which doesn't exist.` });
  }
  if (hasIndex) {
    for (const file of files.filter((candidate) => !linked.has(candidate.file))) {
      problems.push({ kind: "not-indexed", file: file.file, text: `${file.file} isn't linked from ${INDEX}, so Claude won't know it's there.` });
    }
  }
  return { files, problems, hasIndex };
}

// The name comes from the webview: only a plain file name inside the memory folder is accepted.
export function memoryPath(dir: string, file: string): string {
  if (path.basename(file) !== file || !file.endsWith(".md")) {
    throw new Error(`"${file}" isn't a memory file name.`);
  }
  return path.join(dir, file);
}

export function deleteMemory(dir: string, file: string): void {
  if (file === INDEX) {
    throw new Error(`${INDEX} is the index, not a memory.`);
  }
  fs.rmSync(memoryPath(dir, file), { force: true });
  unlinkFromIndex(dir, file);
}

// Drops the index lines that link to `file`, e.g. a memory that was deleted outside Argus.
export function unlinkFromIndex(dir: string, file: string): void {
  const indexPath = path.join(dir, INDEX);
  if (fs.existsSync(indexPath)) {
    const index = fs.readFileSync(indexPath, "utf8");
    const updated = removeFromIndex(index, file);
    if (updated !== index) {
      fs.writeFileSync(indexPath, updated);
    }
  }
}
