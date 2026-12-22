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
  // `scope`: a folder's uri or anything with one (a document, a workspace folder); in a window on a .code-workspace file
  // its folder's own settings file is read on top of the workspace's, as in VS Code.
  getConfiguration(section?: string, scope?: unknown): WorkspaceConfiguration;
  onDidChangeConfiguration: EventEmitter<ConfigurationChangeEvent>["event"];
  // Not part of the vscode API.
  applyRemote(settings: { user: Flat; workspace: Flat; folders?: Record<string, Flat> }): void;
  dispose(): void;
}

export function createConfiguration(runtime: Runtime, defaults: Flat, initial: { user: Flat; workspace: Flat; folders?: Record<string, Flat> }, hasFolder: () => boolean): Configuration {
  let user = { ...initial.user };
  let workspace = { ...initial.workspace };
  // Folder settings by folder path; only in a window on a .code-workspace file.
  let folderLayers: Record<string, Flat> = { ...initial.folders };
  const emitter = new EventEmitter<ConfigurationChangeEvent>();

  const fire = (changedKeys: string[]) => {
    if (changedKeys.length > 0) {
      emitter.fire({ affectsConfiguration: (section) => affects(changedKeys, section) });
    }
  };

  // Paths compared the way the file system does: one separator, no trailing one, case folded where it is.
  const comparable = (file: string) => {
    const plain = file.replace(/[\\/]+/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" || process.platform === "darwin" ? plain.toLowerCase() : plain;
  };
  // The folder (of those with settings) a scope names: the deepest one that holds its path.
  const folderOf = (scope: unknown): string | undefined => {
    const holder = scope as { uri?: { fsPath?: unknown }; fsPath?: unknown } | undefined;
    const fsPath = typeof holder?.fsPath === "string" ? holder.fsPath : typeof holder?.uri?.fsPath === "string" ? holder.uri.fsPath : undefined;
    if (!fsPath) {
      return undefined;
    }
    const mine = comparable(fsPath);
    const inside = Object.keys(folderLayers).filter((folder) => {
      const own = comparable(folder);
      return mine === own || mine.startsWith(own + "/");
    });
    return inside.sort((x, y) => y.length - x.length)[0];
  };

  const effective = (key: string, folder?: string): { found: boolean; value?: unknown } => {
    let result = lookup(defaults, key);
    for (const layer of folder ? [user, workspace, folderLayers[folder] ?? {}] : [user, workspace]) {
      const found = lookup(layer, key);
      if (found.found) {
        result = { found: true, value: result.found ? merge(result.value, found.value) : found.value };
      }
    }
    return result;
  };

  const configuration: Configuration = {
    onDidChangeConfiguration: emitter.event,
    getConfiguration(section, scope) {
      const folder = folderOf(scope);
      const full = (key: string) => (section ? `${section}.${key}` : key);
      const api: WorkspaceConfiguration = {
        get(key: string, defaultValue?: any) {
          const result = effective(full(key), folder);
          return result.found && result.value !== undefined ? (result.value as any) : defaultValue;
        },
        has: (key) => effective(full(key), folder).found,
        inspect(key) {
          const name = full(key);
          const pick = (layer: Flat) => {
            const found = lookup(layer, name);
            return found.found ? (found.value as any) : undefined;
          };
          const result = { key: name, defaultValue: pick(defaults), globalValue: pick(user), workspaceValue: pick(workspace), workspaceFolderValue: folder ? pick(folderLayers[folder] ?? {}) : undefined };
          return result;
        },
        async update(key, value, target) {
          const name = full(key);
          // undefined/null: the workspace when one is open, otherwise the user settings, as VS Code does.
          let scope: "user" | "workspace" | "folder" = target === true || target === GLOBAL ? "user" : target === false || target === WORKSPACE || target === WORKSPACE_FOLDER ? "workspace" : hasFolder() ? "workspace" : "user";
          // A folder of a workspace file: its own settings file (the workspace's would hold it for every folder).
          if (target === WORKSPACE_FOLDER && folder) {
            scope = "folder";
          }
          const layerOf = () => (scope === "user" ? user : scope === "folder" ? folderLayers[folder!] ?? {} : workspace);
          const store = (layer: Flat) => {
            if (scope === "user") {
              user = layer;
            } else if (scope === "folder") {
              folderLayers = { ...folderLayers, [folder!]: layer };
            } else {
              workspace = layer;
            }
          };
          const before = layerOf();
          const next = { ...before };
          if (value === undefined) {
            delete next[name];
          } else {
            next[name] = JSON.parse(JSON.stringify(value));
          }
          store(next);
          if (!same(before[name], next[name])) {
            fire([name]);
          }
          try {
            await runtime.call("settings.update", { scope, key: name, value: value === undefined ? undefined : next[name], ...(scope === "folder" ? { folder } : {}) });
          } catch (error) {
            // Main did not save it: put the old value back so the app does not run on something that isn't on disk.
            const current = layerOf();
            const restored = { ...current };
            if (before[name] === undefined) {
              delete restored[name];
            } else {
              restored[name] = before[name];
            }
            store(restored);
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
      const folders = settings.folders ?? {};
      const pairs: Array<readonly [Flat, Flat]> = [[user, settings.user], [workspace, settings.workspace]];
      for (const folder of new Set([...Object.keys(folderLayers), ...Object.keys(folders)])) {
        pairs.push([folderLayers[folder] ?? {}, folders[folder] ?? {}]);
      }
      for (const [before, after] of pairs) {
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
          if (!same(before[key], after[key])) {
            changed.add(key);
          }
        }
      }
      user = { ...settings.user };
      workspace = { ...settings.workspace };
      folderLayers = { ...settings.folders };
      fire([...changed]);
    },
    dispose: () => emitter.dispose()
  };
  return configuration;
}
