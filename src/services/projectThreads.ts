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

export type ThreadCard = Pick<SessionCard, "column" | "prs" | "open" | "interrupted" | "timers"> & {
  record: Pick<SessionCard["record"], "updatedAt" | "state" | "stateSince" | "lastPromptAt" | "interruptedAt" | "interruptDismissedAt">;
};

export type ThreadReason = "interrupted" | "permission" | "question";

export const RESOLVED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

// What the thread stopped for. A prompt whose process died can't be answered any more, so it counts as interrupted.
export function threadReason({ column, interrupted, open, record }: Omit<ThreadCard, "prs" | "timers">): ThreadReason | undefined {
  if (column === "archived" || column === "working") {
    return undefined;
  }
  if (record.interruptedAt !== undefined) {
    return "interrupted";
  }
  if (column !== "needs-you" || record.state === "done") {
    return undefined;
  }
  return interrupted || !open ? "interrupted" : record.state === "permission" ? "permission" : "question";
}

const cutShortAt = (record: ThreadCard["record"]) => record.interruptedAt ?? Math.max(record.stateSince, record.lastPromptAt ?? 0);

export function isDismissed(record: ThreadCard["record"]): boolean {
  return record.interruptDismissedAt !== undefined && record.interruptDismissedAt >= cutShortAt(record);
}

// The one rule for where a project thread belongs: the board, sidebar, status bar, Projects tab and Overview all use it.
export function threadColumn(card: ThreadCard): SessionColumn {
  const reason = threadReason(card);
  if (reason) {
    return reason === "interrupted" && isDismissed(card.record) ? "idle" : "needs-you";
  }
  if (card.column === "archived" || card.column === "working") {
    return card.column;
  }
  if (card.timers.length > 0) {
    return card.timers.some((timer) => timer.kind !== "wakeup" && timer.kind !== "cron") ? "working" : "scheduled";
  }
  // A finished thread you haven't opened doesn't need you: its report already went to the conversation.
  if (card.column === "needs-you") {
    return card.prs.some((pr) => pr.state === "OPEN") ? "pr-open" : "idle";
  }
  return card.column;
}

// Not the board's pr-open column, which also holds a PR that was just merged or closed. Idle for a week counts as resolved, shown only.
export function threadGroup(card: ThreadCard, now = Date.now()): ThreadGroupId {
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
  const dismissed = threadReason(card) === "interrupted";
  if (!dismissed && card.prs.some((pr) => pr.state === "OPEN")) {
    return "review";
  }
  const idleSince = Math.max(card.record.updatedAt, dismissed ? (card.record.interruptDismissedAt ?? 0) : 0);
  return now - idleSince > RESOLVED_AFTER_MS ? "resolved" : "idle";
}

export function groupThreads<T extends ThreadCard>(cards: T[], now = Date.now()): { id: ThreadGroupId; label: string; cards: T[] }[] {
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

type BoardCard = Pick<SessionCard, "column"> & { record: Pick<SessionCard["record"], "sessionId"> };

// The columns a thread can move its project's card to, busiest first.
const BUSIEST = ["needs-you", "working", "scheduled"] as const;

// The board shows a project as its conversation alone, in the busiest column any of its threads is in.
// An archived conversation comes back only while a thread waits on you.
export function boardCards<T extends BoardCard>(cards: T[], index: ProjectIndex, threadsOf: (threadIds: string[]) => ThreadCard[]): T[] {
  const shown = new Set(cards.map((card) => card.record.sessionId));
  const hidden = new Set<string>();
  const threadColumns = new Map<string, SessionColumn[]>();
  for (const { project, threadIds } of index.projects) {
    const conversation = project.conversationSessionId;
    if (!conversation || !shown.has(conversation)) {
      continue;
    }
    threadIds.forEach((id) => hidden.add(id));
    threadColumns.set(conversation, threadsOf(threadIds).map(threadColumn));
  }
  return cards
    .filter((card) => !hidden.has(card.record.sessionId))
    .map((card) => {
      const columns = threadColumns.get(card.record.sessionId) ?? [];
      const column = BUSIEST.find((busy) => busy === card.column || columns.includes(busy));
      return !column || column === card.column || (card.column === "archived" && column !== "needs-you") ? card : { ...card, column };
    });
}

// The thread a project conversation is in "Needs you" for, and how many others wait. A prompt comes before an
// interrupted thread, then the one that has waited longest.
export interface WaitingThread {
  title: string;
  state: ThreadReason;
  since: number;
  detail?: string;
  more: number;
}

// `waitingThread` is unset while the conversation has a prompt or an interrupted turn of its own.
// `canMarkRead`: the card has an unread reply, or is there for an interrupted thread.
export type Shown<T> = T & { waitingThread?: WaitingThread; canMarkRead: boolean };

export interface Board<T> {
  cards: Shown<T>[];
  needsYou: Shown<T>[];
  working: number;
}

type CountedCard = ThreadCard & Pick<SessionCard, "needsYouRank" | "record">;

// The same order as needsYouRank in sessionColumn.ts.
const REASON_RANK: Record<ThreadReason, number> = { permission: 0, question: 1, interrupted: 2 };

export const waitingSince = (card: Shown<Pick<SessionCard, "record">>): number => card.waitingThread?.since ?? card.record.stateSince;

function waitingOn(cards: CountedCard[]): { first: WaitingThread; interrupted: boolean } | undefined {
  const waiting = cards
    .flatMap((card) => (threadColumn(card) === "needs-you" ? [{ record: card.record, reason: threadReason(card) ?? "interrupted" }] : []))
    .sort((a, b) => Number(a.reason === "interrupted") - Number(b.reason === "interrupted") || a.record.stateSince - b.record.stateSince);
  if (waiting.length === 0) {
    return undefined;
  }
  const [{ record, reason }] = waiting;
  const { title, stateSince, pending, lastMessage } = record;
  return {
    first: { title: title ?? "New chat", state: reason, since: reason === "interrupted" ? (record.interruptedAt ?? stateSince) : stateSince, detail: (reason === "interrupted" ? undefined : pending) ?? lastMessage, more: waiting.length - 1 },
    interrupted: waiting.some((entry) => entry.reason === "interrupted")
  };
}

// The cards the board shows and the counts taken from them, for the Sessions tab, sidebar and status bar.
export function buildBoard<T extends CountedCard>(all: T[], index: ProjectIndex, threadsOf: (threadIds: string[]) => T[]): Board<T> {
  const ownColumn = new Map(all.map((card) => [card.record.sessionId, card.column]));
  const threads = new Map(index.projects.map(({ project, threadIds }) => [project.conversationSessionId, threadIds]));
  const cards = boardCards(all, index, threadsOf).map((card): Shown<T> => {
    const own = ownColumn.get(card.record.sessionId) === "needs-you";
    const unread = own && card.record.state === "done";
    if (card.column !== "needs-you" || (own && !unread)) {
      return { ...card, canMarkRead: false };
    }
    const waiting = waitingOn(threadsOf(threads.get(card.record.sessionId) ?? []));
    if (!waiting) {
      return { ...card, canMarkRead: unread };
    }
    return { ...card, needsYouRank: REASON_RANK[waiting.first.state], waitingThread: waiting.first, canMarkRead: unread || waiting.interrupted };
  });
  // The order the board uses: most urgent first, then newest.
  const latest = (card: Shown<T>) => card.waitingThread?.since ?? card.record.lastMessageAt ?? card.record.startedAt;
  const needsYou = cards.filter((card) => card.column === "needs-you").sort((a, b) => (a.needsYouRank ?? 0) - (b.needsYouRank ?? 0) || latest(b) - latest(a));
  return { cards, needsYou, working: cards.filter((card) => card.column === "working").length };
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
