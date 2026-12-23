// The sidebar: one pane per tree view the extension created (vscode.window.createTreeView), with the view's title
// buttons, inline item buttons and right-click menu from package.json `contributes.menus`.
import type { MenuEntry } from "../shared/menus.ts";
import { menuEntries, splitMenu } from "../shared/menus.ts";
import { evaluateWhen } from "../shared/whenClause.ts";
import { sendEvent } from "./bridge.ts";
import { Codicon } from "./icons.tsx";
import { ExplorerPane } from "./explorer.tsx";
import { FolderHeader } from "./folders.tsx";
import { openMenu } from "./menu.tsx";
import { changed, contextLookup, state } from "./store.ts";
import type { ViewProps } from "./store.ts";
import { TreeModel } from "./treeModel.ts";
import type { TreeNode } from "./treeModel.ts";

const models = new Map<string, TreeModel>();
// The selected row of each view, by node key (handles change when the tree refreshes).
const selected = new Map<string, string>();
const pending = new Map<number, (reply: any) => void>();
let requestCounter = 1;

const runCommand = (command: string, args: unknown[] = []) => sendEvent("command.run", { command, args });

function request(viewId: string) {
  return (type: "children" | "item", params: { handle?: number }) =>
    new Promise<any>((resolve) => {
      const requestId = requestCounter++;
      pending.set(requestId, resolve);
      sendEvent("tree.event", { viewId, type, requestId, ...params });
    });
}

function reportVisibility(): void {
  for (const viewId of Object.keys(state.views)) {
    sendEvent("tree.event", { viewId, type: "visible", visible: state.sidebarVisible });
  }
}

export function setSidebarVisible(visible: boolean): void {
  if (state.sidebarVisible !== visible) {
    state.sidebarVisible = visible;
    reportVisibility();
    changed();
  }
}

// Events from the extension host about its tree views. Returns false for events that are not about trees.
export function handleTreeEvent(name: string, params: any): boolean {
  switch (name) {
    case "tree.register": {
      const model = new TreeModel(request(params.viewId), changed);
      models.set(params.viewId, model);
      state.views = { ...state.views, [params.viewId]: params.props ?? {} };
      sendEvent("tree.event", { viewId: params.viewId, type: "visible", visible: state.sidebarVisible });
      void model.refresh();
      changed();
      return true;
    }
    case "tree.props":
      state.views = { ...state.views, [params.viewId]: { ...params.props } };
      changed();
      return true;
    case "tree.refresh": {
      const model = models.get(params.viewId);
      if (model) {
        void (params.handle === undefined ? model.refresh() : model.refreshElement(params.handle));
      }
      return true;
    }
    case "tree.reply":
      pending.get(params.requestId)?.(params);
      pending.delete(params.requestId);
      return true;
    case "tree.dispose": {
      models.delete(params.viewId);
      selected.delete(params.viewId);
      const { [params.viewId]: _gone, ...rest } = state.views;
      state.views = rest;
      changed();
      return true;
    }
    case "tree.reveal": {
      const model = models.get(params.viewId);
      if (model) {
        void (async () => {
          for (const handle of params.path as number[]) {
            const parent = model.find(handle);
            if (parent) {
              await model.toggle(parent, true);
            }
          }
          const node = model.find(params.handle);
          if (node) {
            if (params.expand) {
              await model.toggle(node, true);
            }
            if (params.select) {
              selected.set(params.viewId, node.key);
              changed();
            }
          }
        })();
      }
      return true;
    }
    default:
      return false;
  }
}

// What the view shows when it has no items: viewsWelcome text, where `[text](command:id)` is a button.
function Welcome({ viewId }: { viewId: string }) {
  const lookup = contextLookup({ view: viewId });
  const entries = (state.contributes.viewsWelcome ?? []).filter((entry) => entry.view === viewId && evaluateWhen(entry.when, lookup));
  return (
    <div class="welcome">
      {entries.flatMap((entry) => entry.contents.split("\n")).filter((line) => line.trim()).map((line) => {
        const link = /^\[([^\]]+)\]\(command:([^)\s]+)\)$/.exec(line.trim());
        return link ? (
          <button class="welcome-button" onClick={() => runCommand(link[2])}>
            {link[1]}
          </button>
        ) : (
          <p>{line}</p>
        );
      })}
    </div>
  );
}

function ItemButtons({ viewId, node }: { viewId: string; node: TreeNode }) {
  const entries = menuEntries(state.contributes, "view/item/context", contextLookup({ view: viewId, viewItem: node.item.contextValue ?? "" }));
  return (
    <span class="inline-actions">
      {splitMenu(entries, "inline").inline.map((entry) => (
        <button
          class="icon-button"
          title={entry.title}
          data-command={entry.command}
          onClick={(event) => {
            event.stopPropagation();
            sendEvent("tree.event", { viewId, type: "run", command: entry.command, handle: node.item.handle });
          }}
        >
          {entry.icon ? <Codicon id={entry.icon} /> : entry.title}
        </button>
      ))}
    </span>
  );
}

function Row({ viewId, model, node, depth }: { viewId: string; model: TreeModel; node: TreeNode; depth: number }) {
  const { item } = node;
  const expandable = item.collapsible !== 0;
  const open = model.isExpanded(node);
  const select = () => {
    selected.set(viewId, node.key);
    sendEvent("tree.event", { viewId, type: "selection", handles: [item.handle] });
    changed();
  };
  return (
    <div
      class={`tree-row${selected.get(viewId) === node.key ? " selected" : ""}`}
      style={{ paddingLeft: `${8 + depth * 14}px` }}
      role="treeitem"
      aria-expanded={expandable ? open : undefined}
      title={item.tooltip}
      data-label={item.label}
      onClick={() => {
        select();
        if (item.hasCommand) {
          sendEvent("tree.event", { viewId, type: "click", handle: item.handle });
        }
        if (expandable && !item.hasCommand) {
          void model.toggle(node).then(() => sendEvent("tree.event", { viewId, type: "expand", handle: item.handle, expanded: model.isExpanded(node) }));
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        select();
        const entries = menuEntries(state.contributes, "view/item/context", contextLookup({ view: viewId, viewItem: item.contextValue ?? "" }));
        openMenu(event.clientX, event.clientY, splitMenu(entries, "inline").groups, (entry) => sendEvent("tree.event", { viewId, type: "run", command: entry.command, handle: item.handle }));
      }}
    >
      <span
        class="twistie"
        onClick={(event) => {
          if (expandable) {
            event.stopPropagation();
            void model.toggle(node).then(() => sendEvent("tree.event", { viewId, type: "expand", handle: item.handle, expanded: model.isExpanded(node) }));
          }
        }}
      >
        {expandable ? <Codicon id={open ? "chevron-down" : "chevron-right"} /> : null}
      </span>
      {item.icon ? <Codicon id={item.icon.id.split("~")[0]} modifier={item.icon.id.split("~")[1]} color={item.icon.color} /> : null}
      <span class="tree-label">{item.label}</span>
      {item.description ? <span class="tree-description">{item.description}</span> : null}
      <ItemButtons viewId={viewId} node={node} />
    </div>
  );
}

function TreeViewPane({ viewId, name }: { viewId: string; name: string }) {
  const props: ViewProps = state.views[viewId] ?? {};
  const model = models.get(viewId);
  const titleEntries = menuEntries(state.contributes, "view/title", contextLookup({ view: viewId }));
  const { inline, groups } = splitMenu(titleEntries, "navigation");
  const rows = model?.rows() ?? [];
  const empty = model?.roots !== undefined && model.roots.length === 0;
  const run = (entry: MenuEntry) => sendEvent("tree.event", { viewId, type: "run", command: entry.command });
  return (
    <section class="pane" data-view={viewId}>
      <header class="pane-header">
        <span class="pane-title">{props.title ?? name}</span>
        {props.badge ? <span class="badge" title={props.badge.tooltip}>{props.badge.value}</span> : null}
        {props.description ? <span class="pane-description">{props.description}</span> : null}
        <span class="spacer" />
        {inline.map((entry) => (
          <button class="icon-button" title={entry.title} data-command={entry.command} onClick={() => run(entry)}>
            {entry.icon ? <Codicon id={entry.icon} /> : entry.title}
          </button>
        ))}
        {groups.length ? (
          <button class="icon-button" title="More Actions..." data-command="more" onClick={(event) => openMenu(event.clientX - 120, event.clientY + 12, groups, run)}>
            <Codicon id="ellipsis" />
          </button>
        ) : null}
      </header>
      <div class="pane-body" role="tree">
        {props.message ? <div class="pane-message">{props.message}</div> : null}
        {model?.error ? <div class="pane-message error">{model.error}</div> : null}
        {empty && !props.message ? <Welcome viewId={viewId} /> : null}
        {rows.map(({ node, depth }) => (
          <Row key={node.key} viewId={viewId} model={model!} node={node} depth={depth} />
        ))}
      </div>
    </section>
  );
}

const DEFAULT_WIDTH = 280;
const MIN_WIDTH = 170;

// Leaves room for the editor beside it.
function clampWidth(value: number): number {
  const room = Math.max(MIN_WIDTH, window.innerWidth - 320);
  return Math.round(Math.min(Math.max(value, MIN_WIDTH), room));
}

// The width is kept per window, like the terminal panel's height.
export function initSidebar(saved: { width?: unknown } | undefined): void {
  if (typeof saved?.width === "number" && Number.isFinite(saved.width)) {
    state.sidebarWidth = clampWidth(saved.width);
  }
}

function setSidebarWidth(width: number): void {
  state.sidebarWidth = clampWidth(width);
  changed();
}

const saveWidth = (): void => sendEvent("sidebar.state", { width: state.sidebarWidth });

// The right edge of the sidebar: drag it, use the arrow keys, or double-click for the default width.
function SidebarSash() {
  const drag = (event: MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = state.sidebarWidth;
    // Listeners on the window, not pointer capture: the drag goes on over the editor's iframes too.
    document.body.classList.add("sidebar-dragging");
    const move = (next: MouseEvent) => setSidebarWidth(startWidth + (next.clientX - startX));
    const up = () => {
      document.body.classList.remove("sidebar-dragging");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      saveWidth();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      setSidebarWidth(state.sidebarWidth + (event.key === "ArrowRight" ? 24 : -24));
      saveWidth();
    }
  };
  const reset = () => {
    setSidebarWidth(DEFAULT_WIDTH);
    saveWidth();
  };
  return <div class="sidebar-sash" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" tabIndex={0} onMouseDown={drag} onKeyDown={key} onDblClick={reset} />;
}

export function Sidebar() {
  if (!state.sidebarVisible) {
    return null;
  }
  const lookup = contextLookup();
  const declared = Object.values(state.contributes.views ?? {}).flat();
  const names = new Map(declared.filter((view) => evaluateWhen(view.when, lookup)).map((view) => [view.id, view.name]));
  // Declared views first, in package.json order, then any the extension or a plugin added.
  const ids = [...names.keys(), ...Object.keys(state.views).filter((id) => !declared.some((view) => view.id === id))].filter((id) => state.views[id]);
  return (
    <>
    <aside class="sidebar" style={{ width: `${state.sidebarWidth}px` }}>
      <FolderHeader />
      <ExplorerPane />
      {ids.length === 0 ? <div class="pane-message">Nothing to show yet.</div> : ids.map((id) => <TreeViewPane key={id} viewId={id} name={names.get(id) ?? id} />)}
    </aside>
    <SidebarSash />
    </>
  );
}

