import { getSessionMessages, type SessionMessage, type SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { readTranscript, withLocalCommandOutput, type TranscriptLine } from "./restore.ts";
import { withWorkflowTasks } from "./workflowHistory.ts";

const CHUNK = 200;

export interface EarlierMessages {
  messages: SessionMessage[];
  // Pass to earlierMessages for the messages before these; unset at the start of the chat.
  earlier?: string;
}

const isBoundary = (line: { type?: string; subtype?: string }) => line.type === "system" && line.subtype === "compact_boundary";

// After a compaction the chain starts with its summary, then any messages the compaction kept, then the new ones.
function withDivider(messages: SessionMessage[], lines: TranscriptLine[]): SessionMessage[] {
  const summary = messages.find((message) => (message as { isCompactSummary?: boolean }).isCompactSummary);
  if (!summary) {
    return messages;
  }
  const rest = messages.filter((message) => message !== summary);
  const byId = new Map(lines.map((line) => [line.uuid, line]));
  let boundary = byId.get(summary.uuid);
  while (boundary && !isBoundary(boundary)) {
    boundary = boundary.parentUuid ? byId.get(boundary.parentUuid) : undefined;
  }
  if (!boundary) {
    return rest;
  }
  const { uuid, sessionId, timestamp = "", compactMetadata } = boundary;
  const divider = { type: "system", subtype: "compact_boundary", uuid, session_id: sessionId, timestamp, compact_metadata: { trigger: compactMetadata?.trigger, pre_tokens: compactMetadata?.preTokens } };
  const after = rest.findIndex((message) => ((message as { timestamp?: string }).timestamp ?? "") >= timestamp);
  const at = after < 0 ? rest.length : after;
  return [...rest.slice(0, at), divider as unknown as SessionMessage, ...rest.slice(at)];
}

export function savedHistory(messages: SessionMessage[], lines: TranscriptLine[]): SessionMessage[] {
  return withWorkflowTasks(withLocalCommandOutput(withDivider(messages, lines), lines));
}

export function earlierCursor(messages: readonly { type?: string; subtype?: string; uuid?: string }[]): string | undefined {
  return messages.find(isBoundary)?.uuid;
}

// The messages before a compaction, newest chunk first. The cursor is the boundary's uuid, then ":<count left to load>".
export async function earlierMessages(sessionId: string, cursor: string, projectsDir?: string): Promise<EarlierMessages> {
  const [boundaryId, left] = cursor.split(":");
  const lines = await readTranscript(sessionId, { until: boundaryId, projectsDir });
  const boundary = lines.at(-1);
  if (boundary?.uuid !== boundaryId) {
    throw new Error("The compaction isn't in the saved conversation.");
  }
  // The SDK builds the chain that ends at the last line it is given, so it gets the file as it was when the chat was compacted.
  const parent = lines.findIndex((line) => line.uuid !== undefined && line.uuid === boundary.logicalParentUuid);
  const entries = lines.slice(0, parent < 0 ? -1 : parent + 1) as SessionStoreEntry[];
  const chain = await getSessionMessages(sessionId, { sessionStore: { append: async () => {}, load: async () => entries } });
  const messages = savedHistory(chain, lines);
  const end = left === undefined ? messages.length : Number(left);
  const start = Math.max(0, end - CHUNK);
  return { messages: messages.slice(start, end), earlier: start > 0 ? `${boundaryId}:${start}` : earlierCursor(messages) };
}
