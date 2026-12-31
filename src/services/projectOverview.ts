import * as fs from "fs";
import * as path from "path";
import { MAX_INSTRUCTIONS } from "../chat/projectPrompt.ts";
import type { ProjectOverview, ProjectThreadRow } from "../chat/protocol.ts";
import type { SessionCard } from "../types";
import { instructionsFile, PROJECTS_DIR, notesDir, readInstructions, type ArgusProject } from "./argusProjects.ts";
import { groupThreads, threadColumn, threadReason } from "./projectThreads.ts";

export function threadRow(card: SessionCard): ProjectThreadRow {
  const column = threadColumn(card);
  const reason = threadReason(card);
  return {
    sessionId: card.record.sessionId,
    title: card.record.title || "New chat",
    column,
    reason,
    since: reason === "interrupted" ? (card.record.interruptedAt ?? card.record.stateSince) : card.record.stateSince,
    where: card.worktree ? `${card.repo} / ${card.worktree}` : card.repo,
    lastMessage: card.column === "working" || card.column === "archived" ? undefined : card.record.lastMessage,
    prs: card.prs.map((pr) => ({ key: pr.key, url: pr.url, state: pr.state, isDraft: pr.isDraft }))
  };
}

// Most recent first, grouped by state: the one place both the Projects tab and the conversation's Overview get their rows.
export function threadGroups(cards: SessionCard[]): ProjectOverview["groups"] {
  const byRecency = [...cards].sort((a, b) => (b.record.lastMessageAt ?? b.record.startedAt) - (a.record.lastMessageAt ?? a.record.startedAt));
  return groupThreads(byRecency).map((group) => ({ id: group.id, label: group.label, threads: group.cards.map(threadRow) }));
}

// MEMORY.md first, then the other notes by name.
function listNotes(dir: string): ProjectOverview["notes"] {
  let names: string[];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch {
    return [];
  }
  names.sort((a, b) => (a === "MEMORY.md" ? -1 : b === "MEMORY.md" ? 1 : a.localeCompare(b)));
  return names.map((name) => ({ name, path: path.join(dir, name) }));
}

export function buildOverview(project: ArgusProject, threadCards: SessionCard[], projects: ArgusProject[], root = PROJECTS_DIR): ProjectOverview {
  const { conversationModel, threadModel, threadEffort, threadPermissionMode, worktrees, paused, archived } = project;
  return {
    projectId: project.id,
    name: project.name,
    goal: project.goal,
    folders: project.folders,
    groups: threadGroups(threadCards),
    instructions: { path: instructionsFile(project.id, root), chars: readInstructions(project.id, root).length, max: MAX_INSTRUCTIONS },
    notes: listNotes(notesDir(project.id, root)),
    settings: { conversationModel, threadModel, threadEffort, threadPermissionMode, worktrees, paused, archived },
    projects: projects.map(({ id, name }) => ({ id, name }))
  };
}
