import type { ArgusProject, ProjectRole } from "../services/argusProjects";

export const MAX_INSTRUCTIONS = 16_000;

const cap = (value: string) => (value.length > MAX_INSTRUCTIONS ? `${value.slice(0, MAX_INSTRUCTIONS)}\n[Cut off at ${MAX_INSTRUCTIONS} characters.]` : value);

const ROLES: Record<ProjectRole, string> = {
  conversation: "This chat is the project conversation: the place the user hands the project tasks. A message that starts with \"Report from thread\" is a thread's last message, sent by Argus, not typed by the user: tell the user what it says, and follow up only as the user or the project instructions say.",
  thread: "This chat is a thread of the project: one task, in its own session."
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
