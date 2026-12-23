import type { ModelOption } from "../../src/chat/protocol";
import { shortLivedQuery } from "./claudeLogin";

const TIMEOUT_MS = 30_000;

// The model picker's list without a chat: a short-lived Claude process answers supportedModels() and is closed.
// No prompt is sent, so it costs no tokens. Backs ArgusApi.models before any chat has reported the list.
export async function loadModels(source: { cwd?: string; claudePath?: string }): Promise<ModelOption[]> {
  const { query, close } = shortLivedQuery(source);
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("Claude Code didn't list its models in time")), TIMEOUT_MS)));
    const models = await Promise.race([query.supportedModels(), timeout]);
    return models.map((model) => ({ value: model.value, displayName: model.displayName, efforts: model.supportedEffortLevels ?? [] }));
  } finally {
    clearTimeout(timer);
    close();
  }
}
