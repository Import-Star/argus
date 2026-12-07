import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { EffortLevel } from "../chat/protocol";
import { pathKey, replaceFileSync } from "./paths.ts";

export const PROJECTS_DIR = path.join(os.homedir(), ".claude", "argus", "projects");

export interface ArgusProject {
  id: string;
  name: string;
  goal: string;
  folders: string[];
  // The project conversation's model, and the model and effort every thread starts with; unset follows the defaults.
  conversationModel?: string;
  threadModel?: string;
  threadEffort?: string;
  conversationSessionId?: string;
  // Where the conversation started, so reopening it resumes under the folder its transcript is in.
  conversationCwd?: string;
  worktrees: boolean;
  paused: boolean;
  archived: boolean;
}

// One file per thread, so the daemon adding a thread never overwrites a window's edit of another.
export interface ProjectThread {
  title?: string;
  // The folder the thread runs in, so a thread the daemon has closed can be resumed.
  cwd?: string;
  // The model and effort the thread started with, so a resume after the daemon closed it keeps them.
  model?: string;
  effort?: string;
  // Whether the project conversation started the thread's current turn, and so wants its report.
  startedByConversation?: boolean;
}

export type ProjectRole = "conversation" | "thread";

export const projectDir = (id: string, root = PROJECTS_DIR) => path.join(root, id);
export const instructionsFile = (id: string, root = PROJECTS_DIR) => path.join(projectDir(id, root), "instructions.md");
export const notesDir = (id: string, root = PROJECTS_DIR) => path.join(projectDir(id, root), "memory");
const threadFile = (id: string, sessionId: string, root: string) => path.join(projectDir(id, root), "threads", `${sessionId}.json`);

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  replaceFileSync(tmp, file);
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

export function readProject(id: string, root = PROJECTS_DIR): ArgusProject | undefined {
  const raw = readJson(path.join(projectDir(id, root), "project.json"));
  if (!raw) {
    return undefined;
  }
  return {
    id,
    name: text(raw.name) ?? id,
    goal: text(raw.goal) ?? "",
    folders: Array.isArray(raw.folders) ? raw.folders.filter((folder): folder is string => typeof folder === "string" && folder !== "") : [],
    conversationModel: text(raw.conversationModel),
    threadModel: text(raw.threadModel),
    threadEffort: text(raw.threadEffort),
    conversationSessionId: text(raw.conversationSessionId),
    conversationCwd: text(raw.conversationCwd),
    worktrees: raw.worktrees === true,
    paused: raw.paused === true,
    archived: raw.archived === true
  };
}

export function writeProject(project: ArgusProject, root = PROJECTS_DIR): void {
  const { id, ...fields } = project;
  writeJson(path.join(projectDir(id, root), "project.json"), fields);
}

export function listProjects(root = PROJECTS_DIR): ArgusProject[] {
  let ids: string[];
  try {
    ids = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
  return ids.flatMap((id) => readProject(id, root) ?? []).sort((a, b) => a.name.localeCompare(b.name));
}

// The folder name comes from the project name, with a number added when it's taken.
export function createProject(fields: Pick<ArgusProject, "name" | "goal" | "folders">, root = PROJECTS_DIR): ArgusProject {
  const slug = fields.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";
  let id = slug;
  for (let n = 2; fs.existsSync(projectDir(id, root)); n++) {
    id = `${slug}-${n}`;
  }
  const project: ArgusProject = { id, ...fields, worktrees: false, paused: false, archived: false };
  writeProject(project, root);
  fs.mkdirSync(notesDir(id, root), { recursive: true });
  return project;
}

export function readInstructions(id: string, root = PROJECTS_DIR): string {
  try {
    return fs.readFileSync(instructionsFile(id, root), "utf8");
  } catch {
    return "";
  }
}

export function readMemoryIndex(id: string, root = PROJECTS_DIR): string {
  try {
    return fs.readFileSync(path.join(notesDir(id, root), "MEMORY.md"), "utf8");
  } catch {
    return "";
  }
}

export function addThread(projectId: string, sessionId: string, thread: ProjectThread = {}, root = PROJECTS_DIR): void {
  writeJson(threadFile(projectId, sessionId, root), thread);
}

export function removeThread(projectId: string, sessionId: string, root = PROJECTS_DIR): void {
  fs.rmSync(threadFile(projectId, sessionId, root), { force: true });
}

export function readThread(projectId: string, sessionId: string, root = PROJECTS_DIR): ProjectThread | undefined {
  const raw = readJson(threadFile(projectId, sessionId, root));
  return raw && { title: text(raw.title), cwd: text(raw.cwd), model: text(raw.model), effort: text(raw.effort), startedByConversation: raw.startedByConversation === true };
}

// Whether the project conversation started the thread's current turn. Does nothing for a thread with no file.
export function markConversationTurn(projectId: string, sessionId: string, started: boolean, root = PROJECTS_DIR): void {
  const thread = readThread(projectId, sessionId, root);
  if (thread && thread.startedByConversation !== started) {
    addThread(projectId, sessionId, { ...thread, startedByConversation: started }, root);
  }
}

export function listThreads(projectId: string, root = PROJECTS_DIR): string[] {
  try {
    return fs.readdirSync(path.join(projectDir(projectId, root), "threads")).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length));
  } catch {
    return [];
  }
}

// The project a session belongs to, by its thread file or as the project conversation.
export function projectOfSession(sessionId: string, root = PROJECTS_DIR): { project: ArgusProject; role: ProjectRole } | undefined {
  for (const project of listProjects(root)) {
    if (project.conversationSessionId === sessionId) {
      return { project, role: "conversation" };
    }
    if (fs.existsSync(threadFile(project.id, sessionId, root))) {
      return { project, role: "thread" };
    }
  }
  return undefined;
}

// Whether a file is inside the project's notes folder, so a note can be written without asking.
// Real paths are compared so a symlink inside the folder can't point a note outside it.
export function isProjectNote(projectId: string, file: string, root = PROJECTS_DIR): boolean {
  const real = (target: string): string => {
    try {
      return fs.realpathSync(target);
    } catch {
      if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error("dangling symlink");
      }
      return path.join(real(path.dirname(target)), path.basename(target));
    }
  };
  try {
    const relative = path.relative(pathKey(real(notesDir(projectId, root))), pathKey(real(path.resolve(file))));
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

// A thread's own model and effort win, then the project's, then Claude Code's settings.
export function threadSetup(project: Pick<ArgusProject, "threadModel" | "threadEffort">, thread: Pick<ProjectThread, "model" | "effort"> | undefined, claude: { model?: string; effort?: EffortLevel }): { model?: string; effort?: EffortLevel } {
  return { model: thread?.model ?? project.threadModel ?? claude.model, effort: (thread?.effort ?? project.threadEffort ?? claude.effort) as EffortLevel | undefined };
}
