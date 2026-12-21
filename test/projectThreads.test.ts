import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { PrSummary, SessionColumn, SessionState } from "../src/types.ts";
import { addThread, createProject, listThreads, readThread, writeProject } from "../src/services/argusProjects.ts";
import { boardCards, groupThreads, indexProjects, moveIntoProject, threadGroup } from "../src/services/projectThreads.ts";

const NOW = Date.UTC(2026, 0, 20);
const DAY = 24 * 60 * 60 * 1000;
const card = (column: SessionColumn, prs: string[] = [], idleDays = 0, state: SessionState = "permission") => ({ column, prs: prs.map((state) => ({ state }) as PrSummary), record: { updatedAt: NOW - idleDays * DAY, state } });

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
    const threads = (columns: string[]) => () => columns.map((column) => (column === "unread" ? { column: "needs-you", record: { state: "done" } } : { column, record: { state: "permission" } })) as never;
    const board = (cards: never[], columns: string[]) => boardCards(cards, index, threads(columns)).map((entry: { record: { sessionId: string }; column: string }) => [entry.record.sessionId, entry.column]);
    assert.deepEqual(board([card("c1", "idle"), card("t1", "working"), card("t3", "idle"), card("x", "idle")], ["working", "idle"]), [["c1", "working"], ["t3", "idle"], ["x", "idle"]]);
    assert.deepEqual(board([card("c1", "working")], ["needs-you", "working"]), [["c1", "needs-you"]]);
    assert.deepEqual(board([card("c1", "idle")], ["unread"]), [["c1", "idle"]]);
    assert.deepEqual(board([card("c1", "idle")], ["unread", "working"]), [["c1", "working"]]);
    assert.deepEqual(board([card("c1", "archived")], ["working"]), [["c1", "archived"]]);
    assert.deepEqual(board([card("t1", "working")], ["working"]), [["t1", "working"]]);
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
