import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrSummary, SessionRecord } from "../src/types.ts";
import { columnFor, isArchivedManually, isArchiveExpired, isInterrupted, needsYouRank, type RegistryEntry, seenReplies } from "../src/services/sessionColumn.ts";

const NOW = 1_000_000;

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return { sessionId: "s1", cwd: "/repo", startedAt: NOW, updatedAt: NOW, stateSince: NOW, state: "idle", prs: [], lastPrompt: "hi", ...overrides };
}

const open: RegistryEntry = { pid: 1, sessionId: "s1", status: "idle" };

function column(r: SessionRecord, opts: { registry?: RegistryEntry; prs?: PrSummary[]; read?: boolean; archivedAt?: number; scheduled?: boolean } = {}) {
  const registry = "registry" in opts ? opts.registry : open;
  return columnFor(r, registry, opts.prs ?? [], opts.read ?? false, isArchivedManually(r, opts.archivedAt), isInterrupted(r, registry), opts.scheduled);
}

describe("isArchivedManually", () => {
  it("stays archived when no prompt came after the archive", () => {
    assert.equal(isArchivedManually(record({ lastPromptAt: 100 }), 200), true);
  });
  it("unarchives when a prompt is sent after the archive", () => {
    assert.equal(isArchivedManually(record({ lastPromptAt: 300 }), 200), false);
  });
  it("is archived for records written before lastPromptAt existed", () => {
    assert.equal(isArchivedManually(record(), 200), true);
  });
  it("is not archived when never archived", () => {
    assert.equal(isArchivedManually(record(), undefined), false);
  });
});

describe("isArchiveExpired", () => {
  const cutoff = 500;
  it("keeps a session that was never archived, however old", () => {
    assert.equal(isArchiveExpired(record({ updatedAt: 1, lastPromptAt: 1 }), undefined, cutoff), false);
  });
  it("removes a session archived before the cutoff", () => {
    assert.equal(isArchiveExpired(record({ lastPromptAt: 100 }), 200, cutoff), true);
  });
  it("counts from the archive time, not the last activity", () => {
    assert.equal(isArchiveExpired(record({ updatedAt: 1, lastPromptAt: 1 }), 600, cutoff), false);
  });
  it("keeps a session brought back by a prompt after archiving", () => {
    assert.equal(isArchiveExpired(record({ lastPromptAt: 300 }), 200, cutoff), false);
  });
});

describe("columnFor", () => {
  it("puts a manually archived session in archived", () => {
    assert.equal(column(record({ lastPromptAt: 1 }), { archivedAt: 2 }), "archived");
  });
  it("moves an archived session back once a new prompt is sent", () => {
    assert.equal(column(record({ state: "working", lastPromptAt: 3 }), { archivedAt: 2, registry: { ...open, status: "busy" } }), "working");
  });
  it("shows a finished unread turn as needs-you", () => {
    assert.equal(column(record({ state: "done" })), "needs-you");
  });
  it("shows a finished read turn as idle", () => {
    assert.equal(column(record({ state: "done" }), { read: true }), "idle");
  });
  it("keeps a session working while the registry is busy, even after Stop", () => {
    assert.equal(column(record({ state: "done" }), { registry: { ...open, status: "busy" } }), "working");
  });
  it("flags a working session whose process is gone as needs-you", () => {
    assert.equal(column(record({ state: "working" }), { registry: undefined }), "needs-you");
  });
  it("keeps an interrupted session with merged PRs in needs-you", () => {
    const pr = { state: "MERGED" } as PrSummary;
    assert.equal(column(record({ state: "working", prs: ["u"] }), { prs: [pr], registry: { ...open, status: "idle", statusUpdatedAt: NOW + 1 } }), "needs-you");
  });
  it("hides a closed session that never had a prompt or title", () => {
    assert.equal(column(record({ lastPrompt: undefined }), { registry: undefined }), undefined);
  });
  it("shows pr-open when a linked PR is open", () => {
    const pr = { url: "u", state: "OPEN" } as PrSummary;
    assert.equal(column(record({ prs: ["u"] }), { prs: [pr], read: true }), "pr-open");
  });
  it("keeps a PR merged since the last prompt in pr-open", () => {
    const pr = { url: "u", state: "MERGED", closedAt: new Date(2_000).toISOString() } as PrSummary;
    assert.equal(column(record({ prs: ["u"], lastPromptAt: 1_000 }), { prs: [pr], read: true }), "pr-open");
  });
  it("moves a merged PR to idle once the user prompts again", () => {
    const pr = { url: "u", state: "MERGED", closedAt: new Date(2_000).toISOString() } as PrSummary;
    assert.equal(column(record({ prs: ["u"], lastPromptAt: 3_000 }), { prs: [pr], read: true }), "idle");
  });
  it("puts an idle session with a timer in scheduled, ahead of pr-open", () => {
    const pr = { url: "u", state: "OPEN" } as PrSummary;
    assert.equal(column(record({ prs: ["u"] }), { prs: [pr], read: true, scheduled: true }), "scheduled");
  });
  it("keeps a finished, unread session with a timer in needs-you", () => {
    assert.equal(column(record({ state: "done" }), { scheduled: true }), "needs-you");
  });
  it("keeps a session with every linked PR merged out of archived", () => {
    const pr = { url: "u", state: "MERGED" } as PrSummary;
    assert.equal(column(record({ prs: ["u"] }), { prs: [pr] }), "idle");
  });
});

describe("seenReplies", () => {
  const card = (sessionId: string, column: "needs-you" | "idle", state: SessionRecord["state"]) => ({ column, record: { sessionId, state } });
  it("marks finished replies in the chats in front of you", () => {
    const cards = [card("a", "needs-you", "done"), card("b", "needs-you", "done"), card("c", "idle", "done")];
    assert.deepEqual(seenReplies(cards, (id) => id !== "b"), ["a"]);
  });
  it("leaves permissions, questions and interrupted sessions alone", () => {
    const cards = [card("a", "needs-you", "permission"), card("b", "needs-you", "question"), card("c", "needs-you", "working")];
    assert.deepEqual(seenReplies(cards, () => true), []);
  });
  it("does nothing when no chat is in front", () => {
    assert.deepEqual(seenReplies([card("a", "needs-you", "done")], () => false), []);
  });
});

describe("needsYouRank", () => {
  it("puts approvals first, then questions, then interrupted turns, then finished ones", () => {
    const ranks = [
      needsYouRank(record({ state: "permission" }), false),
      needsYouRank(record({ state: "question" }), false),
      needsYouRank(record({ state: "working" }), true),
      needsYouRank(record({ state: "done", lastPromptAt: 100, producedAt: 150 }), false),
      needsYouRank(record({ state: "done", lastPromptAt: 100 }), false)
    ];
    assert.deepEqual(ranks, [0, 1, 2, 3, 4]);
  });
  it("counts only what the latest turn made", () => {
    assert.equal(needsYouRank(record({ state: "done", lastPromptAt: 200, producedAt: 150 }), false), 4);
  });
});
