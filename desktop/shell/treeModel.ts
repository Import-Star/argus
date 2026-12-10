// What the sidebar shows for one tree view: nodes loaded lazily from the extension host (by handle), and which
// ones the user opened. Expansion is remembered by a path of ids/labels, not by handle, because a full refresh
// gives every element a new handle.
export interface WireIcon {
  id: string;
  color?: string;
}

export interface WireTreeItem {
  handle: number;
  id?: string;
  label: string;
  description?: string;
  tooltip?: string;
  icon?: WireIcon;
  contextValue?: string;
  collapsible: number;
  hasCommand: boolean;
}

export interface TreeNode {
  key: string;
  item: WireTreeItem;
  children: TreeNode[] | undefined;
}

export type TreeRequest = (type: "children" | "item", params: { handle?: number }) => Promise<any>;

export class TreeModel {
  roots: TreeNode[] | undefined;
  error: string | undefined;
  private readonly expansion = new Map<string, boolean>();
  private generation = 0;
  private readonly request: TreeRequest;
  private readonly changed: () => void;

  constructor(request: TreeRequest, changed: () => void) {
    this.request = request;
    this.changed = changed;
  }

  isExpanded(node: TreeNode): boolean {
    return this.expansion.get(node.key) ?? false;
  }

  // `seen` counts the siblings already given a key, so rows with the same label and no id still get distinct keys
  // (label, label#1, ...), stable while the order of the repeats is.
  private makeNode(parentKey: string, item: WireTreeItem, seen: Map<string, number>): TreeNode {
    const base = `${parentKey}/${item.id ?? item.label}`;
    const repeat = seen.get(base) ?? 0;
    seen.set(base, repeat + 1);
    const key = repeat ? `${base}#${repeat}` : base;
    // The provider's own first choice applies once; after that the user's.
    if (item.collapsible !== 0 && !this.expansion.has(key)) {
      this.expansion.set(key, item.collapsible === 2);
    }
    return { key, item, children: undefined };
  }

  // Loads a node's children, and those of its open children.
  private async loadChildren(parent: TreeNode | undefined, generation: number): Promise<TreeNode[]> {
    const reply = await this.request("children", { handle: parent?.item.handle });
    if (reply.error) {
      throw new Error(reply.error);
    }
    const seen = new Map<string, number>();
    const nodes = (reply.items as WireTreeItem[]).map((item) => this.makeNode(parent?.key ?? "", item, seen));
    await Promise.all(
      nodes.map(async (node) => {
        if (node.item.collapsible !== 0 && this.expansion.get(node.key) && generation === this.generation) {
          node.children = await this.loadChildren(node, generation);
        }
      })
    );
    return nodes;
  }

  // Everything again; the old tree stays on screen until the new one is ready.
  async refresh(): Promise<void> {
    const generation = ++this.generation;
    try {
      const roots = await this.loadChildren(undefined, generation);
      if (generation === this.generation) {
        this.roots = roots;
        this.error = undefined;
      }
    } catch (error) {
      if (generation === this.generation) {
        this.error = (error as Error).message;
      }
    }
    this.changed();
  }

  find(handle: number, nodes: TreeNode[] | undefined = this.roots): TreeNode | undefined {
    for (const node of nodes ?? []) {
      if (node.item.handle === handle) {
        return node;
      }
      const inside = this.find(handle, node.children);
      if (inside) {
        return inside;
      }
    }
    return undefined;
  }

  // One element changed: its own item and its children.
  async refreshElement(handle: number): Promise<void> {
    const node = this.find(handle);
    if (!node) {
      return this.refresh();
    }
    const generation = this.generation;
    try {
      const reply = await this.request("item", { handle });
      if (reply.error || generation !== this.generation) {
        return reply.error ? this.refresh() : undefined;
      }
      node.item = reply.item;
      if (node.item.collapsible !== 0 && this.expansion.get(node.key)) {
        node.children = await this.loadChildren(node, generation);
      } else {
        node.children = undefined;
      }
    } catch {
      return this.refresh();
    }
    this.changed();
  }

  async toggle(node: TreeNode, expanded = !this.isExpanded(node)): Promise<void> {
    this.expansion.set(node.key, expanded);
    if (expanded && !node.children) {
      this.changed();
      try {
        node.children = await this.loadChildren(node, this.generation);
      } catch {
        node.children = [];
      }
    }
    this.changed();
  }

  // Rows in display order, with their depth.
  rows(): Array<{ node: TreeNode; depth: number }> {
    const out: Array<{ node: TreeNode; depth: number }> = [];
    const walk = (nodes: TreeNode[], depth: number) => {
      for (const node of nodes) {
        out.push({ node, depth });
        if (node.children && this.isExpanded(node)) {
          walk(node.children, depth + 1);
        }
      }
    };
    walk(this.roots ?? [], 0);
    return out;
  }
}
