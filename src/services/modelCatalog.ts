import type { ModelInfo } from "../types";

const KEY = "argus.models";
// After a failed load, wait this long before a plugin's list() tries again.
const RETRY_MS = 5 * 60_000;

interface Store {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

// Backs ArgusApi.models: the model picker's list, as the last Argus chat to start got it from Claude Code
// (supportedModels, for the signed-in account). Remembered across reloads. Until a chat has reported it, list() asks
// `load` (a short-lived Claude process) in the background and onDidChange fires when it arrives.
// No vscode import, so it is unit tested.
export class ModelCatalog {
  private models: ModelInfo[];
  private readonly listeners = new Set<(models: readonly ModelInfo[]) => void>();
  private readonly store: Store;
  private readonly hidden: () => readonly string[];
  // Undefined when it can't run yet (the chat bundle hasn't loaded); the next list() tries again.
  private readonly load?: () => Promise<readonly ModelInfo[]> | undefined;
  private loading = false;
  private failedAt = 0;

  constructor(store: Store, hidden: () => readonly string[], load?: () => Promise<readonly ModelInfo[]> | undefined) {
    this.store = store;
    this.hidden = hidden;
    this.load = load;
    this.models = sanitise(store.get<unknown>(KEY));
  }

  // argus.chat.hiddenModels applies here too. A chat keeps its own model in its picker even when hidden, so the
  // list it reports can carry one; it's dropped again here.
  public list(): ModelInfo[] {
    if (!this.models.length) {
      this.fetch();
    }
    const hidden = new Set(this.hidden().map((name) => name.trim().toLowerCase()));
    return this.models.filter((model) => ![model.value, model.displayName].some((name) => hidden.has(name.toLowerCase()))).map((model) => ({ ...model, efforts: [...model.efforts] }));
  }

  public set(models: readonly ModelInfo[]): void {
    const next = sanitise(models);
    if (!next.length || JSON.stringify(next) === JSON.stringify(this.models)) {
      return;
    }
    this.models = next;
    void this.store.update(KEY, next);
    const list = this.list();
    for (const listener of this.listeners) {
      try {
        listener(list);
      } catch (error) {
        console.warn(`Argus: a models listener threw: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private fetch(): void {
    if (!this.load || this.loading || Date.now() - this.failedAt < RETRY_MS) {
      return;
    }
    const pending = this.load();
    if (!pending) {
      return;
    }
    this.loading = true;
    pending.then(
      (models) => {
        this.loading = false;
        if (!sanitise(models).length) {
          this.failedAt = Date.now();
        }
        this.set(models);
      },
      (error: unknown) => {
        this.loading = false;
        this.failedAt = Date.now();
        console.warn(`Argus: couldn't load the model list: ${error instanceof Error ? error.message : String(error)}`);
      }
    );
  }

  public onDidChange(listener: (models: readonly ModelInfo[]) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }
}

function sanitise(value: unknown): ModelInfo[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const item of value) {
    const model = item as Partial<ModelInfo> | null;
    if (!model || typeof model.value !== "string" || !model.value || seen.has(model.value)) {
      continue;
    }
    seen.add(model.value);
    models.push({
      value: model.value,
      displayName: typeof model.displayName === "string" && model.displayName ? model.displayName : model.value,
      efforts: Array.isArray(model.efforts) ? model.efforts.filter((effort): effort is string => typeof effort === "string") : []
    });
  }
  return models;
}
