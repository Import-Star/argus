import type { SessionCard } from "../types";
import { listProjects, listThreads, PROJECTS_DIR, type ArgusProject, type ProjectRole } from "./argusProjects.ts";

export type ThreadGroupId = "review" | "waiting" | "working" | "idle" | "resolved";

export const THREAD_GROUPS: { id: ThreadGroupId; label: string }[] = [
  { id: "review", label: "Ready for review" },
  { id: "waiting", label: "Waiting on you" },
  { id: "working", label: "Working" },
  { id: "idle", label: "Idle" },
  { id: "resolved", label: "Resolved" }
];

type GroupableCard = Pick<SessionCard, "column" | "prs">;

// Not the board's pr-open column, which also holds a PR that was just merged or closed.
export function threadGroup(card: GroupableCard): ThreadGroupId {
  if (card.column === "archived") {
    return "resolved";
  }
  if (card.column === "needs-you") {
    return "waiting";
  }
  if (card.column === "working" || card.column === "scheduled") {
    return "working";
  }
  return card.prs.some((pr) => pr.state === "OPEN") ? "review" : "idle";
}

export function groupThreads<T extends GroupableCard>(cards: T[]): { id: ThreadGroupId; label: string; cards: T[] }[] {
  return THREAD_GROUPS.map((group) => ({ ...group, cards: cards.filter((card) => threadGroup(card) === group.id) })).filter((group) => group.cards.length > 0);
}

// Keeps the first `max` cards in group order, so the cut falls on the last group (Resolved) first.
export function limitGroups<G extends { cards: unknown[] }>(groups: G[], max: number): G[] {
  let left = max;
  const kept: G[] = [];
  for (const group of groups) {
    const cards = group.cards.slice(0, left);
    left -= cards.length;
    if (cards.length > 0) {
      kept.push({ ...group, cards });
    }
  }
  return kept;
}

export interface ProjectSnapshot {
  project: ArgusProject;
  threadIds: string[];
}

export interface ProjectIndex {
  projects: ProjectSnapshot[];
  membership: Map<string, { project: ArgusProject; role: ProjectRole }>;
}

// One scan of the projects folder, so a render looks each session up in memory instead of reading files per card.
export function indexProjects(root = PROJECTS_DIR): ProjectIndex {
  const membership: ProjectIndex["membership"] = new Map();
  const projects = listProjects(root).map((project) => {
    const threadIds = listThreads(project.id, root);
    for (const id of threadIds) {
      membership.set(id, { project, role: "thread" });
    }
    if (project.conversationSessionId) {
      membership.set(project.conversationSessionId, { project, role: "conversation" });
    }
    return { project, threadIds };
  });
  return { projects, membership };
}

// Why a thread is in "Waiting on you".
export function waitingReason(card: Pick<SessionCard, "interrupted" | "record">): "interrupted" | "permission" | "question" | "finished" {
  if (card.interrupted) {
    return "interrupted";
  }
  return card.record.state === "permission" || card.record.state === "question" ? card.record.state : "finished";
}
