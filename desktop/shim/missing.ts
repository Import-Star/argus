// Members the shim lacks. A missing function throws a clear error, a missing event never fires, so one plugin
// registering ten listeners does not stop at the first one the shim doesn't have yet.
import { Disposable } from "./types.ts";
import type { Event } from "./types.ts";

export const NOT_AVAILABLE = "is not available in Argus Desktop";

export interface NamespaceApi {
  functions: string[];
  events: string[];
  variables: string[];
}

export function createLogOnce(log: (message: string) => void): (message: string) => void {
  const seen = new Set<string>();
  return (message) => {
    if (!seen.has(message)) {
      seen.add(message);
      log(message);
    }
  };
}

export function notAvailable(name: string): string {
  return `${name} ${NOT_AVAILABLE}`;
}

const NEVER: Event<unknown> = () => new Disposable(() => {});

// Wraps `impl` so that every name @types/vscode declares for the namespace exists: missing functions throw when
// called, missing events never fire, missing variables are undefined. Undeclared names behave the same way, so a
// plugin written for a newer VS Code fails with this message rather than "x is not a function".
export function namespaceProxy<T extends object>(name: string, impl: T, api: NamespaceApi | undefined, logOnce: (message: string) => void): T {
  const declared = new Set([...(api?.functions ?? []), ...(api?.events ?? []), ...(api?.variables ?? [])]);
  const isEvent = (key: string) => api?.events.includes(key) || /^on(Did|Will)[A-Z]/.test(key);
  const fallback = (key: string): unknown => {
    const full = `vscode.${name}.${key}`;
    if (isEvent(key)) {
      logOnce(`${notAvailable(full)} (its event never fires)`);
      return NEVER;
    }
    if (api?.variables.includes(key)) {
      logOnce(`${notAvailable(full)} (reads as undefined)`);
      return undefined;
    }
    return function missing(): never {
      const message = notAvailable(full);
      logOnce(message);
      throw new Error(message);
    };
  };
  const cache = new Map<string, unknown>();
  const proxy: T = new Proxy(impl, {
    get(target, key, receiver) {
      if (typeof key === "symbol" || key in target) {
        return Reflect.get(target, key, receiver);
      }
      // Module interop and promise checks probe these; they are not API.
      if (key === "then" || key === "__esModule" || key === "toJSON" || key === "default") {
        return undefined;
      }
      if (!cache.has(key)) {
        cache.set(key, fallback(key));
      }
      return cache.get(key);
    },
    has(target, key) {
      return key in target || (typeof key === "string" && declared.has(key));
    },
    ownKeys(target) {
      return [...new Set([...Reflect.ownKeys(target), ...declared])];
    },
    getOwnPropertyDescriptor(target, key) {
      const own = Reflect.getOwnPropertyDescriptor(target, key);
      if (own || typeof key !== "string" || !declared.has(key)) {
        return own;
      }
      return { configurable: true, enumerable: true, writable: false, value: (proxy as any)[key] };
    }
  });
  return proxy;
}

// A class the shim doesn't implement: constructing it throws.
export function missingClass(name: string, logOnce: (message: string) => void): unknown {
  const message = notAvailable(`vscode.${name}`);
  const holder = {
    [name]: class {
      constructor() {
        logOnce(message);
        throw new Error(message);
      }
    }
  };
  return holder[name];
}
