import type { SessionCard, SessionColumn } from "../types";
import { addThread, listProjects, listThreads, PROJECTS_DIR, readThread, removeThread, type ArgusProject, type ProjectRole } from "./argusProjects.ts";

export type ThreadGroupId = "review" | "waiting" | "working" | "idle" | "resolved";

export const THREAD_GROUPS: { id: ThreadGroupId; label: string }[] = [
  { id: "review", label: "Ready for review" },
  { id: "waiting", label: "Waiting on you" },
  { id: "working", label: "Working" },
  { id: "idle", label: "Idle" },
  { id: "resolved", label: "Resolved" }
];

type GroupableCard = Pick<SessionCard, "column" | "prs"> & { record: Pick<SessionCard["record"], "updatedAt" | "state"> };

export const RESOLVED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

// A finished thread you haven't opened doesn't need you: its report already went to the conversation.
export function threadColumn(card: Pick<GroupableCard, "column" | "prs"> & { record: Pick<SessionCard["record"], "state"> }): SessionColumn {
  if (card.column !== "needs-you" || card.record.state !== "done") {
    return card.column;
  }
  return card.prs.some((pr) => pr.state === "OPEN") ? "pr-open" : "idle";
}

// Not the board's pr-open column, which also holds a PR that was just merged or closed. Idle for a week counts as resolved, shown only.
export function threadGroup(card: GroupableCard, now = Date.now()): ThreadGroupId {
  const column = threadColumn(card);
  if (column === "archived") {
    return "resolved";
  }
  if (column === "needs-you") {
    return "waiting";
  }
  if (column === "working" || column === "scheduled") {
    return "working";
  }
  if (card.prs.some((pr) => pr.state === "OPEN")) {
    return "review";
  }
  return now - card.record.updatedAt > RESOLVED_AFTER_MS ? "resolved" : "idle";
}

export function groupThreads<T extends GroupableCard>(cards: T[], now = Date.now()): { id: ThreadGroupId; label: string; cards: T[] }[] {
  return THREAD_GROUPS.map((group) => ({ ...group, cards: cards.filter((card) => threadGroup(card, now) === group.id) })).filter((group) => group.cards.length > 0);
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
export function waitingReason(card: Pick<SessionCard, "interrupted" | "record">): "interrupted" | "permission" | "question" {
  if (card.interrupted) {
    return "interrupted";
  }
  return card.record.state === "permission" ? "permission" : "question";
}

type BoardCard = Pick<SessionCard, "column"> & { record: Pick<SessionCard["record"], "sessionId"> };

// The board shows a project as its conversation alone, in the busiest column any of its threads is in.
export function boardCards<T extends BoardCard>(cards: T[], index: ProjectIndex, threadsOf: (threadIds: string[]) => (Pick<SessionCard, "column"> & { record: Pick<SessionCard["record"], "state"> })[]): T[] {
  const shown = new Set(cards.map((card) => card.record.sessionId));
  const hidden = new Set<string>();
  const busiest = new Map<string, "needs-you" | "working" | undefined>();
  for (const { project, threadIds } of index.projects) {
    const conversation = project.conversationSessionId;
    if (!conversation || !shown.has(conversation)) {
      continue;
    }
    threadIds.forEach((id) => hidden.add(id));
    const columns = threadsOf(threadIds).map((thread) => (thread.column === "needs-you" && thread.record.state === "done" ? undefined : thread.column));
    busiest.set(conversation, columns.includes("needs-you") ? "needs-you" : columns.includes("working") ? "working" : undefined);
  }
  return cards
    .filter((card) => !hidden.has(card.record.sessionId))
    .map((card) => {
      const column = busiest.get(card.record.sessionId);
      return !column || card.column === "archived" || card.column === "needs-you" ? card : { ...card, column };
    });
}

type AttentionCard = BoardCard & Pick<SessionCard, "prs" | "needsYouRank"> & { record: Pick<SessionCard["record"], "sessionId" | "state" | "stateSince"> };

export interface Attention<T> {
  // `waiting` is the thread to act on when a project conversation counts for one of its threads, otherwise the card itself.
  needsYou: { card: T; waiting: T }[];
  working: number;
}

// The counts outside the board (status bar, sidebar badge, Sessions tab badge), taken from the cards the board shows.
export function boardAttention<T extends AttentionCard>(cards: T[], index: ProjectIndex, threadsOf: (threadIds: string[]) => T[]): Attention<T> {
  const board = boardCards(cards, index, threadsOf);
  const own = new Map(cards.map((card) => [card.record.sessionId, card]));
  const threads = new Map(index.projects.map(({ project, threadIds }) => [project.conversationSessionId, threadIds]));
  const waitingThreads = (conversationId: string) => {
    const threadIds = threads.get(conversationId);
    return threadIds?.length ? threadsOf(threadIds).filter((thread) => threadColumn(thread) === "needs-you") : [];
  };
  const byUrgency = (a: T, b: T) => (a.needsYouRank ?? 0) - (b.needsYouRank ?? 0) || a.record.stateSince - b.record.stateSince;

  const needsYou = board.flatMap((card) => {
    const id = card.record.sessionId;
    if (card.column === "needs-you") {
      const itself = own.get(id)?.column === "needs-you" ? [card] : [];
      return [{ card, waiting: [...itself, ...waitingThreads(id)].sort(byUrgency)[0] ?? card }];
    }
    // The board hides an archived conversation's threads, but one that waits on you still counts.
    return card.column === "archived" ? waitingThreads(id).filter((thread) => own.has(thread.record.sessionId)).map((thread) => ({ card: thread, waiting: thread })) : [];
  });
  return {
    needsYou: needsYou.sort((a, b) => (a.waiting.needsYouRank ?? 0) - (b.waiting.needsYouRank ?? 0)),
    working: board.filter((card) => card.column === "working").length
  };
}

type MovableCard = { record: Pick<SessionCard["record"], "sessionId" | "cwd" | "title"> };

// Makes existing sessions threads of a project; `elsewhere` is a session running in another Claude process.
export function moveIntoProject(projectId: string, cards: MovableCard[], index: ProjectIndex, elsewhere: (sessionId: string) => boolean, root = PROJECTS_DIR): { moved: string[]; skipped: string[] } {
  const moved: string[] = [];
  const skipped: string[] = [];
  for (const { record } of cards) {
    const name = record.title || record.sessionId;
    const member = index.membership.get(record.sessionId);
    if (member?.role === "conversation") {
      skipped.push(`${name}: it is a project conversation`);
    } else if (member?.project.id === projectId) {
      skipped.push(`${name}: already in the project`);
    } else if (elsewhere(record.sessionId)) {
      skipped.push(`${name}: it is running in another Claude Code process, such as a terminal; close it there first`);
    } else {
      const old = member && readThread(member.project.id, record.sessionId, root);
      if (member) {
        removeThread(member.project.id, record.sessionId, root);
      }
      addThread(projectId, record.sessionId, { title: record.title, cwd: record.cwd, model: old?.model, effort: old?.effort, moved: true }, root);
      moved.push(record.sessionId);
    }
  }
  return { moved, skipped };
}
