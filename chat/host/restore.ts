import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export interface PanelState {
  view: "single" | "grid";
  sessionIds: string[];
  groupId?: string;
}

export function readPanelState(state: unknown): PanelState | undefined {
  const value = state as Partial<PanelState> | undefined;
  if (!value || !Array.isArray(value.sessionIds)) {
    return undefined;
  }
  const sessionIds = value.sessionIds.filter((id): id is string => typeof id === "string");
  return sessionIds.length > 0 ? { view: value.view === "grid" ? "grid" : "single", sessionIds, groupId: typeof value.groupId === "string" ? value.groupId : undefined } : undefined;
}

export function findTranscript(sessionId: string, projectsDir = path.join(os.homedir(), ".claude", "projects")): string | undefined {
  try {
    const folder = fs.readdirSync(projectsDir).find((name) => fs.existsSync(path.join(projectsDir, name, `${sessionId}.jsonl`)));
    return folder === undefined ? undefined : path.join(projectsDir, folder, `${sessionId}.jsonl`);
  } catch {
    return undefined;
  }
}

// A chat closed before its first prompt has no transcript, so it can't be resumed.
export function hasTranscript(sessionId: string, projectsDir?: string): boolean {
  return findTranscript(sessionId, projectsDir) !== undefined;
}

export interface TranscriptLine {
  type?: string;
  subtype?: string;
  uuid?: string;
  parentUuid?: string | null;
  // On a compact_boundary: the last message before the compaction.
  logicalParentUuid?: string | null;
  compactMetadata?: { trigger?: string; preTokens?: number };
  content?: string;
  sessionId?: string;
  timestamp?: string;
}

const READ_BYTES = 1024 * 1024;

// Parsed a piece at a time so a 100 MB transcript doesn't hold up the other chats in this process.
export async function readTranscript(sessionId: string, { until, projectsDir }: { until?: string; projectsDir?: string } = {}): Promise<TranscriptLine[]> {
  const file = findTranscript(sessionId, projectsDir);
  const lines: TranscriptLine[] = [];
  if (!file) {
    return lines;
  }
  const add = (text: string): boolean => {
    try {
      const line = JSON.parse(text) as TranscriptLine | null;
      if (line && typeof line === "object") {
        lines.push(line);
        return until !== undefined && line.uuid === until;
      }
    } catch {
      // A line cut short by a crash; the rest of the file is still good.
    }
    return false;
  };
  let rest = "";
  for await (const chunk of fs.createReadStream(file, { encoding: "utf8", highWaterMark: READ_BYTES })) {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop() ?? "";
    if (parts.some(add)) {
      return lines;
    }
  }
  add(rest);
  return lines;
}

// getSessionMessages drops system lines, so a local command's output (a forked skill's whole reply) vanished on reopen.
export function withLocalCommandOutput<T extends { uuid?: string }>(messages: T[], lines: TranscriptLine[]): T[] {
  const parents = new Map(lines.filter((line) => line.uuid).map((line) => [line.uuid, line.parentUuid ?? undefined]));
  const kept = new Set(messages.map((message) => message.uuid));
  const after = new Map<string, T[]>();
  for (const line of lines) {
    const content = line.type === "system" && line.subtype === "local_command" ? (line.content ?? "").replace(/<\/?local-command-std(?:out|err)>/g, "").trim() : "";
    if (!content) {
      continue;
    }
    let at = line.parentUuid ?? undefined;
    while (at && !kept.has(at)) {
      at = parents.get(at);
    }
    if (at) {
      after.set(at, [...(after.get(at) ?? []), { type: "system", subtype: "local_command_output", content, uuid: line.uuid, session_id: line.sessionId } as unknown as T]);
    }
  }
  return messages.flatMap((message) => [message, ...(after.get(message.uuid ?? "") ?? [])]);
}
