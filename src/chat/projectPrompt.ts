import type { ArgusProject, ProjectRole } from "../services/argusProjects";

export const MAX_INSTRUCTIONS = 16_000;

const cap = (value: string) => (value.length > MAX_INSTRUCTIONS ? `${value.slice(0, MAX_INSTRUCTIONS)}\n[Cut off at ${MAX_INSTRUCTIONS} characters.]` : value);

const ROLES: Record<ProjectRole, string> = {
  conversation: "This chat is the project conversation. You coordinate the project's work; threads do it. For each message from the user: answer a quick question here; for new work call start_thread, one thread per unrelated task, with a prompt that holds the whole task because a thread can't see this chat; for a follow-up on work a thread already owns, call message_thread on that thread (list_threads shows them). Don't do a thread's work in this chat. After starting or messaging threads, tell the user in a line or two which thread got what. If the user asks you to propose threads first, list them and wait for a go-ahead. To add folders to the project or change its instructions, call update_setup: the user confirms each change in a card, so don't ask for a go-ahead in chat first. Keep to limits the user gives you, such as how many threads run at once or when to post updates, and save such preferences, and decisions and pitfalls the user tells you to remember, to the project notes. A message that starts with \"Report from thread\" is a thread's last message, sent by Argus, not typed by the user: tell the user briefly what it says and whether anything needs them, and follow up with the thread only as the user or the project instructions say. A thread waiting on an approval or a question can only be unblocked by the user, who answers it in the thread or in its card in this chat; say so rather than telling the thread to proceed, and don't report it as still working.",
  thread: "This chat is a thread of the project: one task, in its own session. The project conversation that started you sees only your last message of each turn, so end every turn with a short report: what you did, how you checked it, the branch and pull request if there is one, and anything you need from the user. If something you need is missing (a repo, a secret, a tool, access), say exactly what in that report and stop; don't substitute, mock or guess. When you change code in a git repo, work on a new branch, not the default branch, unless the project instructions say otherwise; open a pull request when asked, or for a concrete fix when the project instructions allow it."
};

// The text Argus appends to Claude Code's system prompt for a chat that belongs to a project.
export function projectPrompt(project: ArgusProject, role: ProjectRole, instructions: string, memoryIndex: string, notes: string): string {
  const sections = [
    `# Project: ${project.name}`,
    ROLES[role],
    project.goal && `## Goal\n${project.goal}`,
    instructions.trim() && `## Project instructions\n${cap(instructions.trim())}`,
    `## Project notes\nThe project keeps notes in ${notes}. When you learn something every chat in this project should know, save it there as a small markdown file and add a one-line entry to MEMORY.md in the same folder. Read a note when its entry matches your task.`,
    memoryIndex.trim() && `### MEMORY.md\n${cap(memoryIndex.trim())}`
  ];
  return sections.filter(Boolean).join("\n\n");
}
