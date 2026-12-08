import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { PrSummary, SessionColumn } from "../src/types.ts";
import { addThread, createProject, writeProject } from "../src/services/argusProjects.ts";
import { groupThreads, indexProjects, limitGroups, threadGroup } from "../src/services/projectThreads.ts";

const NOW = Date.UTC(2026, 0, 20);
const DAY = 24 * 60 * 60 * 1000;
const card = (column: SessionColumn, prs: string[] = [], idleDays = 0) => ({ column, prs: prs.map((state) => ({ state }) as PrSummary), record: { updatedAt: NOW - idleDays * DAY } });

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
});

describe("limitGroups", () => {
  it("cuts Resolved before threads that need action", () => {
    const cards = [...Array(5).fill(0).map(() => card("archived")), card("needs-you")];
    const kept = limitGroups(groupThreads(cards, NOW), 2);
    assert.deepEqual(kept.map((group) => group.cards.length), [1, 1]);
    assert.equal(threadGroup(kept[0].cards[0] as ReturnType<typeof card>, NOW), "waiting");
  });
});
