import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { PrSummary, SessionCard, SessionColumn, SessionRecord, SessionState, SessionTimer } from "../src/types.ts";
import { addThread, createProject, listThreads, readThread, writeProject } from "../src/services/argusProjects.ts";
import { boardCards, buildBoard, groupThreads, indexProjects, moveIntoProject, threadGroup, threadReason } from "../src/services/projectThreads.ts";
import { columnFor, isArchivedManually, isInterrupted, needsYouRank, type RegistryEntry } from "../src/services/sessionColumn.ts";

const NOW = Date.UTC(2026, 0, 20);
const DAY = 24 * 60 * 60 * 1000;
const card = (column: SessionColumn, prs: string[] = [], idleDays = 0, state: SessionState = "permission") => ({ column, open: true, interrupted: false, timers: [], prs: prs.map((state) => ({ state }) as PrSummary), record: { updatedAt: NOW - idleDays * DAY, stateSince: NOW - idleDays * DAY, state } });

describe("threadGroup", () => {
  it("puts a thread in review only while a PR is open", () => {
    assert.equal(threadGroup(card("pr-open", ["OPEN"]), NOW), "review");
    assert.equal(threadGroup(card("pr-open", ["MERGED"]), NOW), "idle");
    assert.equal(threadGroup(card("idle", ["CLOSED"]), NOW), "idle");
  });
  it("lets waiting, working and resolved win over an open PR", () => {
    assert.equal(threadGroup(card("needs-you", ["OPEN"]), NOW), "waiting");
    assert.equal(threadGroup(card("working", ["OPEN"]), NOW), "working");
    assert.equal(threadGroup(card("scheduled"), NOW), "working");
    assert.equal(threadGroup(card("archived", ["OPEN"]), NOW), "resolved");
  });
  it("shows a thread idle for more than a week as resolved, until it has new activity", () => {
    assert.equal(threadGroup(card("idle", [], 7), NOW), "idle");
    assert.equal(threadGroup(card("idle", ["MERGED"], 8), NOW), "resolved");
    assert.equal(threadGroup(card("idle", [], 0), NOW), "idle");
    assert.equal(threadGroup(card("idle", ["OPEN"], 30), NOW), "review");
    assert.equal(threadGroup(card("needs-you", [], 30), NOW), "waiting");
  });
  it("lists groups in a fixed order and leaves empty ones out", () => {
    const groups = groupThreads([card("archived"), card("idle"), card("needs-you")], NOW);
    assert.deepEqual(groups.map((group) => group.id), ["waiting", "idle", "resolved"]);
  });
  it("leaves a finished thread you haven't opened out of waiting: its report already went to the conversation", () => {
    assert.equal(threadGroup(card("needs-you", [], 0, "done"), NOW), "idle");
    assert.equal(threadGroup(card("needs-you", ["OPEN"], 0, "done"), NOW), "review");
    assert.equal(threadGroup(card("needs-you", [], 8, "done"), NOW), "resolved");
  });
});

describe("indexProjects", () => {
  it("maps thread files and the conversation to their project", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-projects-"));
    const acme = createProject({ name: "Acme", goal: "", folders: [] }, root);
    writeProject({ ...acme, conversationSessionId: "c1" }, root);
    addThread(acme.id, "t1", {}, root);
    const { projects, membership } = indexProjects(root);
    assert.deepEqual(projects.map((entry) => [entry.project.id, entry.threadIds]), [["acme", ["t1"]]]);
    assert.equal(membership.get("t1")?.role, "thread");
    assert.equal(membership.get("c1")?.role, "conversation");
    assert.equal(membership.get("other"), undefined);
  });

  it("shows a project on the board as its conversation, in its threads busiest column", () => {
    const card = (sessionId: string, column: string) => ({ record: { sessionId }, column }) as never;
    const index = { projects: [{ project: { conversationSessionId: "c1" }, threadIds: ["t1", "t2"] }, { project: {}, threadIds: ["t3"] }], membership: new Map() } as never;
    const threads = (columns: string[]) => () => columns.map((column) => ({ open: true, timers: [], prs: [], ...(column === "unread" ? { column: "needs-you", record: { state: "done" } } : { column, record: { state: "permission" } }) })) as never;
    const board = (cards: never[], columns: string[]) => boardCards(cards, index, threads(columns)).map((entry: { record: { sessionId: string }; column: string }) => [entry.record.sessionId, entry.column]);
    assert.deepEqual(board([card("c1", "idle"), card("t1", "working"), card("t3", "idle"), card("x", "idle")], ["working", "idle"]), [["c1", "working"], ["t3", "idle"], ["x", "idle"]]);
    assert.deepEqual(board([card("c1", "working")], ["needs-you", "working"]), [["c1", "needs-you"]]);
    assert.deepEqual(board([card("c1", "idle")], ["unread"]), [["c1", "idle"]]);
    assert.deepEqual(board([card("c1", "idle")], ["unread", "working"]), [["c1", "working"]]);
    assert.deepEqual(board([card("c1", "archived")], ["working", "unread"]), [["c1", "archived"]]);
    assert.deepEqual(board([card("c1", "archived"), card("t1", "needs-you")], ["needs-you"]), [["c1", "needs-you"]]);
    assert.deepEqual(board([card("t1", "working")], ["working"]), [["t1", "working"]]);
  });
});

describe("buildBoard", () => {
  const RANK: Partial<Record<SessionState, number>> = { permission: 0, question: 1, working: 2 };
  const card = (sessionId: string, column: SessionColumn, state: SessionState = "done", stateSince = NOW) =>
    ({ column, open: true, timers: [], prs: [], interrupted: column === "needs-you" && state === "working", needsYouRank: column === "needs-you" ? (RANK[state] ?? 4) : undefined, record: { sessionId, title: `Chat ${sessionId}`, state, stateSince, startedAt: stateSince } }) as unknown as SessionCard;
  const board = (all: SessionCard[], projects: { conversation?: string; threadIds: string[] }[]) => {
    const index = { projects: projects.map(({ conversation, threadIds }) => ({ project: { conversationSessionId: conversation }, threadIds })), membership: new Map() } as never;
    const { cards, needsYou, working } = buildBoard(all, index, (ids) => all.filter((entry) => ids.includes(entry.record.sessionId)));
    return { cards: cards.map((entry) => [entry.record.sessionId, entry.column]), needsYou: needsYou.map((entry) => entry.record.sessionId), working, threads: needsYou.map((entry) => entry.waitingThread) };
  };
  const finished = Array.from({ length: 40 }, (_, n) => card(`f${n}`, "needs-you"));
  const finishedIds = finished.map((entry) => entry.record.sessionId);

  it("lists a project as its conversation, leaves its finished threads out and counts its working threads once", () => {
    const cards = [card("x", "needs-you", "question"), ...finished, card("w1", "working"), card("w2", "working"), card("c1", "idle")];
    assert.deepEqual(board(cards, [{ conversation: "c1", threadIds: [...finishedIds, "w1", "w2"] }]), { cards: [["x", "needs-you"], ["c1", "working"]], needsYou: ["x"], working: 1, threads: [undefined] });
  });
  it("describes a project by the prompt that has waited longest and says how many others wait", () => {
    const cards = [card("p1", "needs-you", "permission", NOW), card("q", "needs-you", "question", NOW - DAY), card("i", "needs-you", "working", NOW - 1000), ...finished, card("c1", "idle", "done", NOW - 9 * DAY)];
    const { needsYou, threads } = board(cards, [{ conversation: "c1", threadIds: ["p1", "q", "i", ...finishedIds] }]);
    assert.deepEqual(needsYou, ["c1"]);
    assert.deepEqual(threads, [{ title: "Chat q", state: "question", since: NOW - DAY, detail: undefined, more: 2 }]);
  });
  it("keeps the conversation's own prompt ahead of its threads, but names a waiting thread over an unread reply", () => {
    const waiting = (state: SessionState) => board([card("p1", "needs-you", "permission", NOW - DAY), card("c1", "needs-you", state)], [{ conversation: "c1", threadIds: ["p1"] }]).threads;
    assert.deepEqual(waiting("question"), [undefined]);
    assert.equal(waiting("done")[0]?.title, "Chat p1");
  });
  it("orders a project by its thread's state and wait, not the conversation's age", () => {
    const cards = [card("new", "needs-you", "question", NOW - 1000), card("old", "needs-you", "question", NOW - 2 * DAY), card("p", "needs-you", "permission", NOW - 3 * DAY), card("q", "needs-you", "question", NOW - DAY), card("c1", "idle", "done", NOW - 9 * DAY)];
    assert.deepEqual(board(cards, [{ conversation: "c1", threadIds: ["q"] }]).needsYou, ["p", "new", "c1", "old"]);
  });
  it("keeps a thread whose conversation is missing or out of scope", () => {
    const thread = card("t1", "needs-you", "permission");
    assert.deepEqual(board([thread], [{ threadIds: ["t1"] }]).needsYou, ["t1"]);
    assert.deepEqual(board([thread], [{ conversation: "elsewhere", threadIds: ["t1"] }]).needsYou, ["t1"]);
  });
  it("brings an archived conversation back only while a thread waits on you", () => {
    const project = [{ conversation: "c1", threadIds: ["t1", "w1", ...finishedIds] }];
    const back = board([card("t1", "needs-you", "working"), ...finished, card("c1", "archived")], project);
    assert.deepEqual([back.cards, back.needsYou, back.threads[0]?.state], [[["c1", "needs-you"]], ["c1"], "interrupted"]);
    assert.deepEqual(board([card("t1", "idle"), card("w1", "working"), ...finished, card("c1", "archived")], project), { cards: [["c1", "archived"]], needsYou: [], working: 0, threads: [] });
  });
});

// Every thread state through columnFor, as SessionStore builds cards, to what the project's card and the Overview show.
describe("project thread states", () => {
  const HOUR = 60 * 60 * 1000;
  const TURN = NOW - 2 * HOUR;
  const live = (status: string): RegistryEntry => ({ pid: 1, sessionId: "t", status, statusUpdatedAt: TURN + 1000 });
  const timer = (kind: SessionTimer["kind"]): SessionTimer => ({ kind, label: "job", since: TURN });
  const pr = { state: "OPEN" } as PrSummary;
  type Thread = Partial<SessionRecord> & { registry?: RegistryEntry; read?: boolean; timers?: SessionTimer[]; pr?: boolean; archived?: boolean };

  const cardOf = (sessionId: string, { registry, read = false, timers = [], pr: hasPr, archived, ...fields }: Thread): SessionCard => {
    const record = { sessionId, title: sessionId, cwd: "/work/acme", startedAt: TURN, updatedAt: TURN, stateSince: TURN, lastPromptAt: TURN, lastPrompt: "go", state: "done", ...fields, prs: [] } as SessionRecord;
    const prs = hasPr ? [pr] : [];
    const interrupted = isInterrupted(record, registry);
    const column = columnFor(record, registry, prs, read, isArchivedManually(record, archived ? NOW : undefined), interrupted, timers.length > 0) as SessionColumn;
    return { record, column, prs, timers, interrupted, read, open: Boolean(registry), needsYouRank: column === "needs-you" ? needsYouRank(record, interrupted) : undefined } as unknown as SessionCard;
  };
  const show = (threads: Thread[], conversation: Thread = { registry: live("idle"), read: true }) => {
    const all = [cardOf("c1", conversation), ...threads.map((thread, i) => cardOf(`t${i + 1}`, thread))];
    const index = { projects: [{ project: { conversationSessionId: "c1" }, threadIds: threads.map((_, i) => `t${i + 1}`) }], membership: new Map() } as never;
    const [card] = buildBoard(all, index, (ids) => all.filter((entry) => ids.includes(entry.record.sessionId))).cards;
    const waiting = card.waitingThread;
    return [card.column, all.slice(1).map((entry) => threadGroup(entry, NOW)).join(), waiting ? `${waiting.title} ${waiting.state} +${waiting.more}` : "", card.canMarkRead ? "mark read" : ""];
  };

  const idle = live("idle");
  const busy = live("busy");
  const cut: Thread = { state: "working" };
  const unread: Thread = { registry: idle };
  const dismissed: Thread = { ...cut, interruptDismissedAt: NOW - HOUR };
  const reopened: Thread = { state: "idle", registry: idle, stateSince: NOW - HOUR, interruptedAt: TURN };

  const TABLE: [name: string, threads: Thread[], expected: string[], conversation?: Thread][] = [
    ["working", [{ state: "working", registry: busy }], ["working", "working", "", ""]],
    ["sub-agent running after the turn", [{ registry: busy }], ["working", "working", "", ""]],
    ["background command, unread", [{ registry: idle, timers: [timer("command")] }], ["working", "working", "", ""]],
    ["background command, read", [{ registry: idle, read: true, timers: [timer("command")] }], ["working", "working", "", ""]],
    ["background command with an open PR", [{ registry: idle, pr: true, timers: [timer("monitor")] }], ["working", "working", "", ""]],
    ["wake-up, unread", [{ registry: idle, timers: [timer("wakeup")] }], ["scheduled", "working", "", ""]],
    ["wake-up, read", [{ registry: idle, read: true, timers: [timer("cron")] }], ["scheduled", "working", "", ""]],
    ["wake-up and a background command", [{ registry: idle, timers: [timer("wakeup"), timer("command")] }], ["working", "working", "", ""]],
    ["done, unread", [{ registry: idle }], ["idle", "idle", "", ""]],
    ["done, read", [{ registry: idle, read: true }], ["idle", "idle", "", ""]],
    ["done, unread, process gone", [{}], ["idle", "idle", "", ""]],
    ["done with an open PR", [{ registry: idle, pr: true }], ["idle", "review", "", ""]],
    ["interrupted, process gone", [cut], ["needs-you", "waiting", "t1 interrupted +0", "mark read"]],
    ["interrupted with Esc", [{ ...cut, registry: idle }], ["needs-you", "waiting", "t1 interrupted +0", "mark read"]],
    ["interrupted, reopened with nothing sent", [reopened], ["needs-you", "waiting", "t1 interrupted +0", "mark read"]],
    ["interrupted, conversation unread", [cut], ["needs-you", "waiting", "t1 interrupted +0", "mark read"], unread],
    ["interrupted, conversation archived", [cut], ["needs-you", "waiting", "t1 interrupted +0", "mark read"], { read: true, archived: true }],
    ["interrupted, conversation has a question", [cut], ["needs-you", "waiting", "", ""], { state: "question", registry: busy }],
    ["permission", [{ state: "permission", registry: busy }], ["needs-you", "waiting", "t1 permission +0", ""]],
    ["question", [{ state: "question", registry: busy }], ["needs-you", "waiting", "t1 question +0", ""]],
    ["permission, conversation unread", [{ state: "permission", registry: busy }], ["needs-you", "waiting", "t1 permission +0", "mark read"], unread],
    ["permission, process crashed", [{ state: "permission" }], ["needs-you", "waiting", "t1 interrupted +0", "mark read"]],
    ["old interruption and a new prompt", [{ ...cut, updatedAt: NOW - 7 * DAY, stateSince: NOW - 7 * DAY }, { state: "permission", registry: busy }], ["needs-you", "waiting,waiting", "t2 permission +1", "mark read"]],
    ["dismissed interruption and a prompt", [dismissed, { state: "permission", registry: busy }], ["needs-you", "idle,waiting", "t2 permission +0", ""]],
    ["dismissed interruption and a working thread", [dismissed, { state: "working", registry: busy }], ["working", "idle,working", "", ""]],
    ["dismissed", [dismissed], ["idle", "idle", "", ""]],
    ["dismissed with an open PR", [{ ...dismissed, pr: true }], ["idle", "idle", "", ""]],
    ["dismissed a week after it was cut short", [{ ...dismissed, updatedAt: NOW - 8 * DAY, stateSince: NOW - 8 * DAY, lastPromptAt: NOW - 8 * DAY }], ["idle", "idle", "", ""]],
    ["dismissed, then reopened", [{ ...reopened, interruptDismissedAt: NOW - 1.5 * HOUR }], ["idle", "idle", "", ""]],
    ["dismissed, continued, interrupted again", [{ ...dismissed, lastPromptAt: NOW - HOUR / 2 }], ["needs-you", "waiting", "t1 interrupted +0", "mark read"]],
    ["dismissed, conversation archived", [dismissed], ["archived", "idle", "", ""], { read: true, archived: true }],
    ["stopped while waiting", [{ state: "ended" }], ["idle", "idle", "", ""]],
    ["archived while interrupted", [{ ...cut, archived: true }], ["idle", "resolved", "", ""]],
    ["working, conversation archived", [{ state: "working", registry: busy }], ["archived", "working", "", ""], { read: true, archived: true }],
    ["wake-up under a working conversation", [{ registry: idle, timers: [timer("wakeup")] }], ["working", "working", "", ""], { state: "working", registry: busy }]
  ];
  for (const [name, threads, expected, conversation] of TABLE) {
    it(name, () => assert.deepEqual(show(threads, conversation), expected));
  }

  it("still says a dismissed thread was interrupted", () => {
    assert.equal(threadReason(cardOf("t1", dismissed)), "interrupted");
  });
  it("leaves an ordinary chat's column alone", () => {
    assert.equal(cardOf("x", { registry: idle, timers: [timer("command")] }).column, "needs-you");
    assert.equal(cardOf("x", dismissed).column, "needs-you");
    assert.equal(cardOf("x", reopened).column, "idle");
  });
});

describe("moveIntoProject", () => {
  it("makes chats threads with the moved flag, moves a thread between projects, and skips conversations and chats running elsewhere", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-move-"));
    const acme = createProject({ name: "Acme", goal: "", folders: [] }, root);
    const docs = createProject({ name: "Docs", goal: "", folders: [] }, root);
    writeProject({ ...acme, conversationSessionId: "c1" }, root);
    addThread(docs.id, "t1", { model: "opus", effort: "high" }, root);
    const card = (sessionId: string) => ({ record: { sessionId, cwd: "/work/acme", title: `Chat ${sessionId}` } });
    const { moved, skipped } = moveIntoProject(acme.id, ["s1", "t1", "c1", "term"].map(card), indexProjects(root), (id) => id === "term", root);
    assert.deepEqual(moved, ["s1", "t1"]);
    assert.equal(skipped.length, 2);
    const thread = readThread(acme.id, "s1", root);
    assert.deepEqual([thread?.title, thread?.cwd, thread?.moved], ["Chat s1", "/work/acme", true]);
    assert.deepEqual(listThreads(docs.id, root), []);
    assert.deepEqual([readThread(acme.id, "t1", root)?.model, readThread(acme.id, "t1", root)?.effort], ["opus", "high"]);
    assert.match(moveIntoProject(acme.id, [card("s1")], indexProjects(root), () => false, root).skipped[0], /already in the project/);
    fs.rmSync(root, { recursive: true });
  });
});
