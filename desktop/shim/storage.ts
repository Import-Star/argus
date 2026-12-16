import type { Runtime } from "./runtime.ts";
import { Disposable, EventEmitter } from "./types.ts";

export type Scope = "global" | "workspace";

export interface Memento {
  keys(): readonly string[];
  get<T>(key: string, defaultValue?: T): T | undefined;
  update(key: string, value: unknown): Promise<void>;
  setKeysForSync(keys: readonly string[]): void;
}

export interface MementoHandle {
  memento: Memento;
  // The main process changed a key (another window wrote it).
  applyRemote(key: string, value: unknown): void;
}

// The main process owns the data: code reads, changes and writes back whole objects, so separate files per
// window would lose writes. Reads are local and synchronous; update() changes the local copy first and resolves
// when the main process has saved it.
export function createMemento(runtime: Runtime, scope: Scope, initial: Record<string, unknown>): MementoHandle {
  const values = new Map<string, unknown>(Object.entries(initial));
  const memento: Memento = {
    keys: () => [...values.keys()],
    get<T>(key: string, defaultValue?: T): T | undefined {
      return values.has(key) ? (values.get(key) as T) : defaultValue;
    },
    async update(key, value) {
      // Stored as JSON, so what is read back is what the next start sees.
      const stored = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
      if (stored === undefined) {
        values.delete(key);
      } else {
        values.set(key, stored);
      }
      await runtime.call("state.update", { scope, key, value: stored });
    },
    setKeysForSync() {}
  };
  return {
    memento,
    applyRemote(key, value) {
      if (value === undefined) {
        values.delete(key);
      } else {
        values.set(key, value);
      }
    }
  };
}

export interface SecretStorage {
  get(key: string): Promise<string | undefined>;
  store(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  onDidChange: EventEmitter<{ key: string }>["event"];
}

// Encrypted with Electron's safeStorage, which only the main process can use.
export function createSecrets(runtime: Runtime): { secrets: SecretStorage; disposable: Disposable } {
  const changed = new EventEmitter<{ key: string }>();
  const subscription = runtime.on("secrets.changed", (params: { key: string }) => changed.fire({ key: params.key }));
  return {
    secrets: {
      get: (key) => runtime.call<string | undefined>("secrets.get", { key }),
      async store(key, value) {
        await runtime.call("secrets.store", { key, value });
        changed.fire({ key });
      },
      async delete(key) {
        await runtime.call("secrets.delete", { key });
        changed.fire({ key });
      },
      onDidChange: changed.event
    },
    disposable: new Disposable(() => {
      subscription.dispose();
      changed.dispose();
    })
  };
}
