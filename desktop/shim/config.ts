import type { Runtime } from "./runtime.ts";
import { EventEmitter } from "./types.ts";

// vscode.ConfigurationTarget values.
const GLOBAL = 1;
const WORKSPACE = 2;
const WORKSPACE_FOLDER = 3;

export type Flat = Record<string, unknown>;

export interface ConfigurationChangeEvent {
  affectsConfiguration(section: string, scope?: unknown): boolean;
}

// Default values from package.json contributes.configuration (an object or an array of objects).
export function defaultsFrom(packageJSON: { contributes?: { configuration?: unknown } }): Flat {
  const configuration = packageJSON.contributes?.configuration;
  const sections = Array.isArray(configuration) ? configuration : configuration ? [configuration] : [];
  const defaults: Flat = {};
  for (const section of sections as Array<{ properties?: Record<string, { default?: unknown }> }>) {
    for (const [key, property] of Object.entries(section.properties ?? {})) {
      if (property && "default" in property) {
        defaults[key] = property.default;
      }
    }
  }
  return defaults;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// `section` is a prefix of the key, or the key itself, or the other way round (a parent object changed).
function affects(changedKeys: string[], section: string): boolean {
  return changedKeys.some((key) => key === section || key.startsWith(`${section}.`) || section.startsWith(`${key}.`));
}

// Reads and writes keys by their full dotted name, as settings.json holds them. A request for a prefix
// ("argus.plugins") returns the object built from the keys below it.
function lookup(layer: Flat, key: string): { found: boolean; value?: unknown } {
  if (key in layer) {
    return { found: true, value: layer[key] };
  }
  const prefix = `${key}.`;
  let object: Record<string, unknown> | undefined;
  for (const [name, value] of Object.entries(layer)) {
    if (name.startsWith(prefix)) {
      object ??= {};
      setPath(object, name.slice(prefix.length).split("."), value);
    }
  }
  return object ? { found: true, value: object } : { found: false };
}

function setPath(target: Record<string, unknown>, parts: string[], value: unknown): void {
  let cursor = target;
  parts.slice(0, -1).forEach((part) => {
    const next = cursor[part];
    cursor = typeof next === "object" && next !== null ? (next as Record<string, unknown>) : (cursor[part] = {});
  });
  cursor[parts[parts.length - 1]] = value;
}

function merge(base: unknown, over: unknown): unknown {
  if (typeof base === "object" && base && !Array.isArray(base) && typeof over === "object" && over && !Array.isArray(over)) {
    return { ...(base as object), ...(over as object) };
  }
  return over;
}

export interface WorkspaceConfiguration {
  get<T>(section: string, defaultValue?: T): T | undefined;
  has(section: string): boolean;
  inspect<T>(section: string): { key: string; defaultValue?: T; globalValue?: T; workspaceValue?: T; workspaceFolderValue?: T } | undefined;
  update(section: string, value: unknown, configurationTarget?: number | boolean | null, overrideInLanguage?: boolean): Promise<void>;
  [key: string]: unknown;
}

export interface Configuration {
  getConfiguration(section?: string): WorkspaceConfiguration;
  onDidChangeConfiguration: EventEmitter<ConfigurationChangeEvent>["event"];
  // Not part of the vscode API.
  applyRemote(settings: { user: Flat; workspace: Flat }): void;
  dispose(): void;
}

export function createConfiguration(runtime: Runtime, defaults: Flat, initial: { user: Flat; workspace: Flat }, hasFolder: () => boolean): Configuration {
  let user = { ...initial.user };
  let workspace = { ...initial.workspace };
  const emitter = new EventEmitter<ConfigurationChangeEvent>();

  const fire = (changedKeys: string[]) => {
    if (changedKeys.length > 0) {
      emitter.fire({ affectsConfiguration: (section) => affects(changedKeys, section) });
    }
  };

  const effective = (key: string): { found: boolean; value?: unknown } => {
    let result = lookup(defaults, key);
    for (const layer of [user, workspace]) {
      const found = lookup(layer, key);
      if (found.found) {
        result = { found: true, value: result.found ? merge(result.value, found.value) : found.value };
      }
    }
    return result;
  };

  const configuration: Configuration = {
    onDidChangeConfiguration: emitter.event,
    getConfiguration(section) {
      const full = (key: string) => (section ? `${section}.${key}` : key);
      const api: WorkspaceConfiguration = {
        get(key: string, defaultValue?: any) {
          const result = effective(full(key));
          return result.found && result.value !== undefined ? (result.value as any) : defaultValue;
        },
        has: (key) => effective(full(key)).found,
        inspect(key) {
          const name = full(key);
          const pick = (layer: Flat) => {
            const found = lookup(layer, name);
            return found.found ? (found.value as any) : undefined;
          };
          const result = { key: name, defaultValue: pick(defaults), globalValue: pick(user), workspaceValue: pick(workspace), workspaceFolderValue: undefined };
          return result;
        },
        async update(key, value, target) {
          const name = full(key);
          // undefined/null: the workspace when one is open, otherwise the user settings, as VS Code does.
          const scope = target === true || target === GLOBAL ? "user" : target === false || target === WORKSPACE || target === WORKSPACE_FOLDER ? "workspace" : hasFolder() ? "workspace" : "user";
          const before = scope === "user" ? user : workspace;
          const next = { ...before };
          if (value === undefined) {
            delete next[name];
          } else {
            next[name] = JSON.parse(JSON.stringify(value));
          }
          if (scope === "user") {
            user = next;
          } else {
            workspace = next;
          }
          if (!same(before[name], next[name])) {
            fire([name]);
          }
          try {
            await runtime.call("settings.update", { scope, key: name, value: value === undefined ? undefined : next[name] });
          } catch (error) {
            // Main did not save it: put the old value back so the app does not run on something that isn't on disk.
            const current = scope === "user" ? user : workspace;
            const restored = { ...current };
            if (before[name] === undefined) {
              delete restored[name];
            } else {
              restored[name] = before[name];
            }
            if (scope === "user") {
              user = restored;
            } else {
              workspace = restored;
            }
            if (!same(current[name], restored[name])) {
              fire([name]);
            }
            throw error;
          }
        }
      };
      // Settings can be read as properties too (config.enabled), like VS Code's object.
      return new Proxy(api, {
        get(target, prop, receiver) {
          if (typeof prop === "string" && !(prop in target)) {
            const result = effective(full(prop));
            return result.found ? result.value : undefined;
          }
          return Reflect.get(target, prop, receiver);
        }
      });
    },
    applyRemote(settings) {
      const changed = new Set<string>();
      for (const [before, after] of [[user, settings.user], [workspace, settings.workspace]] as const) {
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
          if (!same(before[key], after[key])) {
            changed.add(key);
          }
        }
      }
      user = { ...settings.user };
      workspace = { ...settings.workspace };
      fire([...changed]);
    },
    dispose: () => emitter.dispose()
  };
  return configuration;
}
