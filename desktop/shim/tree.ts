// createTreeView / registerTreeDataProvider. The window page asks for children by handle (a number standing for an
// element object) and sends clicks and menu commands back by handle, so commands receive the provider's own element
// objects, not copies.
import { basename } from "node:path";
import type { Runtime } from "./runtime.ts";
import { GenerationHandles } from "./handles.ts";
import { markdownOrText, wireIcon } from "./icons.ts";
import type { WireIcon } from "./icons.ts";
import { Disposable, EventEmitter } from "./types.ts";
import type { IDisposable } from "./types.ts";

export interface WireTreeItem {
  handle: number;
  id?: string;
  label: string;
  description?: string;
  tooltip?: string;
  icon?: WireIcon;
  contextValue?: string;
  // vscode.TreeItemCollapsibleState: 0 none, 1 collapsed, 2 expanded.
  collapsible: number;
  hasCommand: boolean;
}

interface TreeItemLike {
  label?: string | { label: string };
  id?: string;
  description?: string | boolean;
  tooltip?: unknown;
  iconPath?: unknown;
  contextValue?: string;
  collapsibleState?: number;
  resourceUri?: { fsPath: string };
  command?: { command: string; arguments?: unknown[] };
}

interface Provider<T> {
  getChildren(element?: T): T[] | null | undefined | PromiseLike<T[] | null | undefined>;
  getTreeItem(element: T): TreeItemLike | PromiseLike<TreeItemLike>;
  getParent?(element: T): T | null | undefined | PromiseLike<T | null | undefined>;
  onDidChangeTreeData?: (listener: (element: T | T[] | undefined | null | void) => unknown) => IDisposable;
}

export interface WireViewProps {
  title?: string;
  description?: string;
  message?: string;
  badge?: { value: number; tooltip?: string };
}

export function toWireItem<T>(handle: number, item: TreeItemLike): WireTreeItem {
  const label = typeof item.label === "string" ? item.label : item.label?.label ?? (item.resourceUri ? basename(item.resourceUri.fsPath) : "");
  return {
    handle,
    id: item.id,
    label,
    description: typeof item.description === "string" ? item.description : undefined,
    tooltip: markdownOrText(item.tooltip),
    icon: wireIcon(item.iconPath),
    contextValue: item.contextValue,
    collapsible: item.collapsibleState ?? 0,
    hasCommand: Boolean(item.command)
  };
}

export interface TreesApi {
  createTreeView(viewId: string, options: { treeDataProvider: Provider<any> }): Record<string, unknown>;
  registerTreeDataProvider(viewId: string, provider: Provider<any>): Disposable;
  // What the window page needs again after it reloads.
  snapshot(): Array<{ viewId: string; props: WireViewProps }>;
  dispose(): void;
}

export function createTrees(runtime: Runtime, run: (command: string, args: unknown[]) => void): TreesApi {
  const views = new Map<string, { props(): WireViewProps; handleEvent(event: any): void; dispose(): void }>();

  const subscription = runtime.on("tree.event", (event: { viewId: string }) => views.get(event.viewId)?.handleEvent(event));

  function createTreeView(viewId: string, options: { treeDataProvider: Provider<any> }): Record<string, unknown> {
    views.get(viewId)?.dispose();
    const provider = options.treeDataProvider;
    const handles = new GenerationHandles<any>();
    let items = new Map<number, TreeItemLike>();
    const expand = new EventEmitter<{ element: unknown }>();
    const collapse = new EventEmitter<{ element: unknown }>();
    const selectionEmitter = new EventEmitter<{ selection: unknown[] }>();
    const visibilityEmitter = new EventEmitter<{ visible: boolean }>();
    const checkbox = new EventEmitter<unknown>();
    const props: WireViewProps = {};
    let selection: unknown[] = [];
    let visible = false;
    let disposed = false;
    const send = (type: string, params: Record<string, unknown> = {}) => {
      if (!disposed) {
        runtime.notify(`tree.${type}`, { viewId, ...params }, { ui: true });
      }
    };
    const sendProps = () => send("props", { props });

    const changeSubscription = provider.onDidChangeTreeData?.((changed) => {
      const list = Array.isArray(changed) ? changed : changed === undefined || changed === null ? [] : [changed];
      const known = list.map((element) => handles.existingHandle(element));
      if (list.length === 0 || known.some((handle) => handle === undefined)) {
        handles.nextGeneration();
        items = new Map();
        send("refresh");
      } else {
        for (const handle of known) {
          send("refresh", { handle });
        }
      }
    });

    async function itemFor(element: unknown): Promise<WireTreeItem> {
      const handle = handles.handleFor(element);
      const item = await provider.getTreeItem(element);
      items.set(handle, item);
      return toWireItem(handle, item);
    }

    async function childrenOf(handle: number | undefined): Promise<WireTreeItem[]> {
      const element = handle === undefined ? undefined : handles.get(handle);
      if (handle !== undefined && element === undefined) {
        return [];
      }
      const children = (await provider.getChildren(element)) ?? [];
      const out: WireTreeItem[] = [];
      for (const child of children) {
        out.push(await itemFor(child));
      }
      return out;
    }

    async function reply(requestId: number, work: () => Promise<unknown>, key: string): Promise<void> {
      try {
        send("reply", { requestId, [key]: await work() });
      } catch (error) {
        runtime.log(`tree ${viewId}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
        send("reply", { requestId, error: error instanceof Error ? error.message : String(error) });
      }
    }

    const handleEvent = (event: any) => {
      switch (event.type) {
        case "children":
          void reply(event.requestId, () => childrenOf(event.handle), "items");
          break;
        case "item":
          void reply(
            event.requestId,
            async () => {
              const element = handles.get(event.handle);
              if (element === undefined) {
                throw new Error("unknown tree element");
              }
              return itemFor(element);
            },
            "item"
          );
          break;
        case "click": {
          void (async () => {
            const element = handles.get(event.handle);
            const item = items.get(event.handle) ?? (element === undefined ? undefined : await provider.getTreeItem(element));
            if (item?.command) {
              run(item.command.command, item.command.arguments ?? []);
            }
          })().catch((error) => runtime.log(`tree ${viewId} click: ${error}`));
          break;
        }
        case "run":
          // A view title command takes no argument, an item's menu command the item's element.
          run(event.command, event.handle === undefined ? [] : [handles.get(event.handle)]);
          break;
        case "expand": {
          const element = handles.get(event.handle);
          if (element !== undefined) {
            (event.expanded ? expand : collapse).fire({ element });
          }
          break;
        }
        case "selection":
          selection = (event.handles as number[]).map((handle) => handles.get(handle)).filter((element) => element !== undefined);
          selectionEmitter.fire({ selection: [...selection] });
          break;
        case "visible":
          if (visible !== event.visible) {
            visible = event.visible;
            visibilityEmitter.fire({ visible });
          }
          break;
        default:
          break;
      }
    };

    const view: Record<string, unknown> = {
      get selection() {
        return selection;
      },
      get visible() {
        return visible;
      },
      onDidExpandElement: expand.event,
      onDidCollapseElement: collapse.event,
      onDidChangeSelection: selectionEmitter.event,
      onDidChangeVisibility: visibilityEmitter.event,
      onDidChangeCheckboxState: checkbox.event,
      async reveal(element: unknown, revealOptions?: { select?: boolean; focus?: boolean; expand?: boolean | number }) {
        const handle = handles.existingHandle(element);
        if (handle === undefined) {
          return;
        }
        // Parents first, so the window page can open them before it selects the element.
        const path: number[] = [];
        for (let parent = await provider.getParent?.(element); parent !== undefined && parent !== null; parent = await provider.getParent?.(parent)) {
          path.unshift(handles.handleFor(parent));
        }
        send("reveal", { handle, path, select: revealOptions?.select !== false, focus: Boolean(revealOptions?.focus), expand: revealOptions?.expand });
      },
      dispose() {
        if (disposed) {
          return;
        }
        send("dispose");
        disposed = true;
        views.delete(viewId);
        changeSubscription?.dispose();
        for (const emitter of [expand, collapse, selectionEmitter, visibilityEmitter, checkbox]) {
          emitter.dispose();
        }
      }
    };
    for (const name of ["title", "description", "message", "badge"] as const) {
      Object.defineProperty(view, name, {
        enumerable: true,
        get: () => props[name],
        set: (value: never) => {
          props[name] = value;
          sendProps();
        }
      });
    }
    views.set(viewId, { props: () => ({ ...props }), handleEvent, dispose: () => (view.dispose as () => void)() });
    send("register", { props });
    return view;
  }

  return {
    createTreeView,
    registerTreeDataProvider(viewId, provider) {
      const view = createTreeView(viewId, { treeDataProvider: provider });
      return new Disposable(() => (view.dispose as () => void)());
    },
    snapshot: () => [...views.entries()].map(([viewId, view]) => ({ viewId, props: view.props() })),
    dispose() {
      subscription.dispose();
      for (const view of [...views.values()]) {
        view.dispose();
      }
    }
  };
}
