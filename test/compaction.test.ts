import { getSessionMessages, type SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { earlierCursor, earlierMessages, savedHistory } from "../chat/host/compaction.ts";
import { readTranscript } from "../chat/host/restore.ts";

const SESSION = "11111111-0000-4000-8000-000000000001";

type Line = Record<string, unknown>;

// Writes lines the way Claude Code does: each one's parent is the line before it unless told otherwise.
class Transcript {
  public readonly lines: (Line | string)[] = [];
  private last: string | null = null;
  private clock = Date.parse("2026-01-01T10:00:00.000Z");

  private add(uuid: string, line: Line): this {
    this.clock += 1000;
    this.lines.push({ uuid, parentUuid: this.last, sessionId: SESSION, isSidechain: false, timestamp: new Date(this.clock).toISOString(), ...line });
    this.last = uuid;
    return this;
  }

  public user(uuid: string, extra: Line = {}): this {
    return this.add(uuid, { type: "user", message: { role: "user", content: `prompt ${uuid}` }, ...extra });
  }

  public reply(uuid: string, extra: Line = {}): this {
    return this.add(uuid, { type: "assistant", message: { id: `msg_${uuid}`, role: "assistant", content: [{ type: "text", text: `reply ${uuid}` }] }, ...extra });
  }

  public compact(uuid: string, kept: string[] = []): this {
    const summary = `${uuid}-summary`;
    const preserved = kept.length > 0 ? { preservedMessages: { anchorUuid: summary, uuids: kept, allUuids: kept } } : {};
    this.add(uuid, { type: "system", subtype: "compact_boundary", content: "Conversation compacted", parentUuid: null, logicalParentUuid: this.last, compactMetadata: { trigger: "auto", preTokens: 120_000, ...preserved } });
    return this.user(summary, { isCompactSummary: true, isVisibleInTranscriptOnly: true });
  }

  public rewindTo(uuid: string): this {
    this.last = uuid;
    return this;
  }

  public raw(text: string): this {
    this.lines.push(text);
    return this;
  }

  // The uuids a chat shows: what it opens with, then with each load of earlier messages added.
  public async load(): Promise<string[][]> {
    const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), "argus-proj-"));
    fs.mkdirSync(path.join(projectsDir, "-acme"));
    fs.writeFileSync(path.join(projectsDir, "-acme", `${SESSION}.jsonl`), this.lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n"));
    const lines = await readTranscript(SESSION, { projectsDir });
    const opened = savedHistory(await getSessionMessages(SESSION, { sessionStore: { append: async () => {}, load: async () => lines as SessionStoreEntry[] } }), lines);
    let shown = opened.map((message) => message.uuid as string);
    const steps = [shown];
    for (let before = earlierCursor(opened); before; ) {
      const { messages, earlier } = await earlierMessages(SESSION, before, projectsDir);
      shown = [...messages.map((message) => message.uuid as string).filter((uuid) => !shown.includes(uuid)), ...shown];
      steps.push(shown);
      before = earlier;
    }
    return steps;
  }
}

describe("messages from before a compaction", () => {
  it("opens with the messages since the compaction and loads the rest, showing a kept message once", async () => {
    const steps = await new Transcript().user("u1").reply("a1").user("u2").reply("a2").compact("c1", ["a2"]).user("u3").reply("a3").load();
    assert.deepEqual(steps, [
      ["a2", "c1", "u3", "a3"],
      ["u1", "a1", "u2", "a2", "c1", "u3", "a3"]
    ]);
  });

  it("goes back through each compaction in turn", async () => {
    const steps = await new Transcript().user("u1").reply("a1").compact("c1").user("u2").reply("a2").compact("c2", ["a2"]).user("u3").reply("a3").load();
    assert.deepEqual(steps, [
      ["a2", "c2", "u3", "a3"],
      ["c1", "u2", "a2", "c2", "u3", "a3"],
      ["u1", "a1", "c1", "u2", "a2", "c2", "u3", "a3"]
    ]);
  });

  it("leaves out rewound messages and subagent messages", async () => {
    const steps = await new Transcript()
      .user("u1").reply("a1")
      .user("dropped-u").reply("dropped-a")
      .rewindTo("a1").user("u2")
      .user("agent-u", { isSidechain: true })
      .rewindTo("u2").reply("a2")
      .compact("c1").user("u3")
      .load();
    assert.deepEqual(steps.at(-1), ["u1", "a1", "u2", "a2", "c1", "u3"]);
  });

  it("skips lines that don't parse", async () => {
    const steps = await new Transcript().user("u1").raw('{"type":"user","uuid":"cut').reply("a1").raw("null").compact("c1").user("u2").load();
    assert.deepEqual(steps, [["c1", "u2"], ["u1", "a1", "c1", "u2"]]);
  });

  it("still opens, without the summary, when the compaction's own line is broken", async () => {
    const transcript = new Transcript().user("u1").reply("a1").compact("c1").user("u2").reply("a2");
    transcript.lines[2] = '{"type":"system","uuid":"c1"';
    assert.deepEqual(await transcript.load(), [["u2", "a2"]]);
  });

  it("loads a long stretch in chunks", async () => {
    const transcript = new Transcript();
    for (let turn = 0; turn < 230; turn++) {
      transcript.user(`u${turn}`).reply(`a${turn}`);
    }
    const steps = await transcript.compact("c1").user("last").load();
    assert.deepEqual(steps.map((shown) => shown.length), [2, 202, 402, 462]);
    assert.equal(steps.at(-1)?.[0], "u0");
    assert.equal(new Set(steps.at(-1)).size, 462);
  });
});
