import * as fs from "fs";
import * as path from "path";
import type { BackgroundAgent, SessionTimer } from "../types";

// What Claude Code writes to <transcript folder>/<session id>/subagents/agent-<id>.meta.json. It rewrites the file
// with finished: true just before it tells the main agent the sub-agent is done. A sub-agent that stops to wait on
// background commands of its own gets a notification too, but finished stays unset.
interface AgentMeta {
  agentType?: string;
  description?: string;
  model?: string;
  toolUseId?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  requestShape?: string;
  finished?: boolean;
}

interface MetaFile {
  meta: AgentMeta;
  mtimeMs: number;
}

const META_FILE = /^agent-(.+)\.meta\.json$/;
// A sub-agent's transcript starts with its prompt; the first timestamp is when it started.
const HEAD_BYTES = 65_536;
const FIRST_TIMESTAMP = /"timestamp":"([^"]+)"/;

// Per folder: its mtime when last listed, and each agent's parsed meta file. Long sessions have hundreds of
// (mostly foreground) agents, and the board refreshes on every hook event.
const folders = new Map<string, { mtimeMs: number; metas: Map<string, MetaFile> }>();
const starts = new Map<string, number>();

export function subagentFolder(transcriptPath: string, sessionId: string): string {
  return path.join(path.dirname(transcriptPath), sessionId, "subagents");
}

// The session's background sub-agents, oldest first. processStart is when the session's current Claude process
// started, or undefined when the session isn't open: an agent that hasn't finished is running only if it wrote to
// its transcript since then, since background agents die with the process that started them.
export function readBackgroundAgents(transcriptPath: string, sessionId: string, processStart: number | undefined): BackgroundAgent[] {
  const folder = subagentFolder(transcriptPath, sessionId);
  const metas = readFolder(folder);
  const agents: BackgroundAgent[] = [];
  for (const [id, file] of metas) {
    const { meta } = file;
    if (meta.requestShape !== "background") {
      continue;
    }
    const transcript = path.join(folder, `agent-${id}.jsonl`);
    const startedAt = startOf(transcript) ?? file.mtimeMs;
    let state: BackgroundAgent["state"] = "done";
    let endedAt: number | undefined = file.mtimeMs;
    if (!meta.finished) {
      const written = mtimeOf(transcript) ?? file.mtimeMs;
      state = processStart !== undefined && written >= processStart ? "running" : "stopped";
      endedAt = state === "running" ? undefined : written;
    }
    agents.push({
      id,
      description: (meta.description ?? "").replace(/\s+/g, " ").trim(),
      agentType: meta.agentType || "agent",
      model: meta.model,
      toolUseId: meta.toolUseId,
      worktreePath: meta.worktreePath,
      branch: meta.worktreeBranch,
      state,
      startedAt,
      endedAt
    });
  }
  return agents.sort((a, b) => a.startedAt - b.startedAt);
}

// Running background agents as board timers, so the card shows each one and stays in Scheduled while they work.
// Once Claude Code writes meta files they replace the agent timers read from the transcript, which end at the
// first notification, including one that only says the agent is waiting on its own background work.
export function withAgentTimers(timers: SessionTimer[], agents: readonly BackgroundAgent[] | undefined): SessionTimer[] {
  if (!agents?.length) {
    return timers;
  }
  const running = agents
    .filter((agent) => agent.state === "running")
    .map((agent): SessionTimer => ({ kind: "agent", label: agent.description.slice(0, 200) || agent.agentType, since: agent.startedAt }));
  return [...timers.filter((timer) => timer.kind !== "agent"), ...running];
}

function readFolder(folder: string): Map<string, MetaFile> {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(folder).mtimeMs;
  } catch {
    folders.delete(folder);
    return new Map();
  }
  const cached = folders.get(folder);
  if (cached && cached.mtimeMs === mtimeMs) {
    // Finished agents don't change; an unfinished one's file is rewritten when it finishes.
    for (const [id, file] of cached.metas) {
      if (file.meta.requestShape === "background" && !file.meta.finished) {
        const fresh = readMeta(path.join(folder, `agent-${id}.meta.json`), file);
        if (fresh) {
          cached.metas.set(id, fresh);
        }
      }
    }
    return cached.metas;
  }
  let names: string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return cached?.metas ?? new Map();
  }
  const metas = new Map<string, MetaFile>();
  for (const name of names) {
    const id = META_FILE.exec(name)?.[1];
    const file = id ? readMeta(path.join(folder, name), cached?.metas.get(id)) : undefined;
    if (id && file) {
      metas.set(id, file);
    }
  }
  folders.set(folder, { mtimeMs, metas });
  return metas;
}

function readMeta(file: string, previous: MetaFile | undefined): MetaFile | undefined {
  try {
    const mtimeMs = fs.statSync(file).mtimeMs;
    if (previous && previous.mtimeMs === mtimeMs) {
      return previous;
    }
    return { meta: JSON.parse(fs.readFileSync(file, "utf8")) as AgentMeta, mtimeMs };
  } catch {
    // Missing, or caught halfway through a write: keep what we had.
    return previous;
  }
}

function mtimeOf(file: string): number | undefined {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

// When the transcript was created, or else the first timestamp in it. Both are fixed, so it is read once.
function startOf(transcript: string): number | undefined {
  const known = starts.get(transcript);
  if (known !== undefined) {
    return known;
  }
  let started: number | undefined;
  try {
    const birth = fs.statSync(transcript).birthtimeMs;
    started = birth > 0 ? birth : firstTimestamp(transcript);
  } catch {
    return undefined;
  }
  if (started !== undefined) {
    starts.set(transcript, started);
  }
  return started;
}

function firstTimestamp(transcript: string): number | undefined {
  const fd = fs.openSync(transcript, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const length = fs.readSync(fd, buffer, 0, HEAD_BYTES, 0);
    const stamp = FIRST_TIMESTAMP.exec(buffer.toString("utf8", 0, length))?.[1];
    const parsed = stamp ? Date.parse(stamp) : NaN;
    return Number.isNaN(parsed) ? undefined : parsed;
  } finally {
    fs.closeSync(fd);
  }
}
