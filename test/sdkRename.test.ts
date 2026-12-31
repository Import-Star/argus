import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as readline from "node:readline";
import { PassThrough } from "node:stream";
import { it } from "node:test";
import { query, type Query, type SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";

// renameSession isn't in sdk.d.ts, so an SDK update that changes it gives no type error and chat names stop syncing.
it("the SDK sends a rename as a control request", async () => {
  const requests: Record<string, unknown>[] = [];
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const claude = Object.assign(new EventEmitter(), { stdin, stdout, killed: false, exitCode: null, kill: () => stdout.end() !== undefined });
  readline.createInterface({ input: stdin }).on("line", (line) => {
    const { request_id, request } = JSON.parse(line) as { request_id: string; request: Record<string, unknown> };
    requests.push(request);
    stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response: {} } })}\n`);
  });
  const q = query({ prompt: new PassThrough({ objectMode: true }), options: { spawnClaudeCodeProcess: () => claude as unknown as SpawnedProcess } }) as Query & {
    renameSession(title: string, sessionId: string, source: "host"): Promise<void>;
  };
  await q.renameSession("Acme", "s1", "host");
  q.close();
  const { subtype, title, session_id, source } = requests.at(-1) ?? {};
  assert.deepEqual({ subtype, title, session_id, source }, { subtype: "rename_session", title: "Acme", session_id: "s1", source: "host" });
});
