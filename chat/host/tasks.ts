import { getSubagentMessages, listSubagents, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ChatSession } from "./ChatSession";

const MAX_CHARS = 4000;
const MAX_REPORT_CHARS = 20_000;

type Block = { type?: string; text?: string; name?: string; input?: Record<string, unknown> };

function describeBlock(block: Block): string {
  if (block.type === "text") {
    return block.text?.trim() ?? "";
  }
  if (block.type !== "tool_use") {
    return "";
  }
  const arg = block.input?.file_path ?? block.input?.command ?? block.input?.pattern ?? block.input?.description ?? "";
  return `${block.name ?? "tool"}  ${String(arg).split("\n")[0].slice(0, 120)}`.trimEnd();
}

function blocksOf(message: unknown): Block[] {
  const content = (message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? content : [];
}

function assistantText(message: unknown): string {
  return blocksOf(message).map(describeBlock).filter(Boolean).join("\n");
}

// A sub-agent ends by handing its report back with the SubagentHandback tool. Undefined while it is still working,
// including when it went back to work (used a tool) after it had reported.
export function handbackReport(messages: readonly { type: string; message?: unknown }[]): string | undefined {
  let report: string | undefined;
  for (const message of messages) {
    if (message.type !== "assistant") {
      continue;
    }
    for (const block of blocksOf(message.message)) {
      if (block.type === "tool_use" && block.name === "SubagentHandback" && typeof block.input?.message === "string") {
        report = block.input.message;
      } else if (block.type === "tool_use") {
        report = undefined;
      }
    }
  }
  return report?.trim() || undefined;
}

// Standalone task_ids are the agent id (sometimes one-letter prefixed); workflow agents pass their agentId.
// listSubagents also finds subagents/workflows/<run>/agent-<id>.jsonl.
async function findAgentId(sessionId: string, cwd: string, taskId: string): Promise<string | undefined> {
  const ids = await listSubagents(sessionId, { dir: cwd });
  return ids.find((id) => id === taskId) ?? ids.find((id) => id.endsWith(taskId) || taskId.endsWith(id));
}

async function readAgent(session: ChatSession, taskId: string) {
  const agentId = await findAgentId(session.sessionId, session.meta.cwd, taskId);
  return agentId ? getSubagentMessages(session.sessionId, agentId, { dir: session.meta.cwd }) : undefined;
}

export async function agentMessages(session: ChatSession, taskId: string): Promise<SDKMessage[]> {
  return ((await readAgent(session, taskId)) ?? []) as unknown as SDKMessage[];
}

export async function taskOutput(session: ChatSession, taskId: string): Promise<string> {
  try {
    const messages = await readAgent(session, taskId);
    if (!messages) {
      return "No transcript for this agent yet.";
    }
    const report = handbackReport(messages);
    if (report) {
      return report.length > MAX_REPORT_CHARS ? `${report.slice(0, MAX_REPORT_CHARS)}…` : report;
    }
    const lines = messages.filter((message) => message.type === "assistant").map((message) => assistantText(message.message)).filter(Boolean);
    const text = lines.join("\n\n");
    return text.length > MAX_CHARS ? text.slice(-MAX_CHARS) : text || "No output yet.";
  } catch (error) {
    return `Could not read the agent output: ${error instanceof Error ? error.message : String(error)}`;
  }
}
