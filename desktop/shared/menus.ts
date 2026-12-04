// Menus from package.json `contributes.menus`: which entries show for a context, in what order, which are inline
// buttons, and what the command palette lists.
import { evaluateWhen } from "./whenClause.ts";
import type { ContextLookup } from "./whenClause.ts";

export interface CommandContribution {
  command: string;
  title: string;
  category?: string;
  // "$(refresh)" or a {light, dark} pair of files.
  icon?: string | { light: string; dark: string };
  enablement?: string;
}

export interface MenuContribution {
  command: string;
  when?: string;
  group?: string;
}

export interface Contributes {
  commands?: CommandContribution[];
  menus?: Record<string, MenuContribution[]>;
  keybindings?: Array<{ command: string; key?: string; mac?: string; linux?: string; win?: string; when?: string }>;
  views?: Record<string, Array<{ id: string; name: string; when?: string; icon?: string }>>;
  viewsWelcome?: Array<{ view: string; contents: string; when?: string }>;
}

export interface MenuEntry {
  command: string;
  title: string;
  // Codicon name for a button ("refresh"), when the command has a "$(name)" icon.
  icon?: string;
  group: string;
  order: number;
}

function iconName(icon: CommandContribution["icon"]): string | undefined {
  return typeof icon === "string" ? /^\$\(([a-z0-9-]+)\)$/i.exec(icon)?.[1] : undefined;
}

export function commandTitle(command: CommandContribution): string {
  return command.category && !command.title.startsWith(`${command.category}:`) ? `${command.category}: ${command.title}` : command.title;
}

function groupRank(group: string): string {
  return group === "navigation" ? "\u0000" : group;
}

// Entries of one menu whose `when` passes, grouped and sorted the VS Code way ("navigation" first, then groups by
// name, "name@3" orders within the group). Commands that package.json doesn't declare keep their id as the title.
export function menuEntries(contributes: Contributes | undefined, menu: string, lookup: ContextLookup): MenuEntry[] {
  const commands = new Map((contributes?.commands ?? []).map((command) => [command.command, command]));
  const entries: MenuEntry[] = [];
  for (const item of contributes?.menus?.[menu] ?? []) {
    if (!evaluateWhen(item.when, lookup)) {
      continue;
    }
    const command = commands.get(item.command);
    const [group, order] = (item.group ?? "").split("@");
    entries.push({ command: item.command, title: command?.title ?? item.command, icon: iconName(command?.icon), group, order: order === undefined || Number.isNaN(Number(order)) ? 0 : Number(order) });
  }
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (groupRank(a.entry.group) < groupRank(b.entry.group) ? -1 : groupRank(a.entry.group) > groupRank(b.entry.group) ? 1 : a.entry.order - b.entry.order || a.index - b.index))
    .map(({ entry }) => entry);
}

// Inline buttons: the "navigation" group of a view title, the "inline" group of an item menu. The rest goes in a
// menu (the "..." of the title, or the right-click menu), as lists separated by group.
export function splitMenu(entries: readonly MenuEntry[], inlineGroup: "navigation" | "inline"): { inline: MenuEntry[]; groups: MenuEntry[][] } {
  const inline = entries.filter((entry) => entry.group === inlineGroup);
  const groups: MenuEntry[][] = [];
  for (const entry of entries) {
    if (entry.group === inlineGroup) {
      continue;
    }
    const last = groups[groups.length - 1];
    if (last && last[0].group === entry.group) {
      last.push(entry);
    } else {
      groups.push([entry]);
    }
  }
  return { inline, groups };
}

export interface PaletteEntry {
  command: string;
  label: string;
}

// Every contributed command, except those hidden by a `commandPalette` entry whose `when` fails; and, when the
// registry is known, only commands somebody has registered.
export function paletteEntries(contributes: Contributes | undefined, lookup: ContextLookup, registered?: ReadonlySet<string>): PaletteEntry[] {
  const hidden = new Set<string>();
  for (const item of contributes?.menus?.commandPalette ?? []) {
    if (!evaluateWhen(item.when, lookup)) {
      hidden.add(item.command);
    }
  }
  return (contributes?.commands ?? [])
    .filter((command) => command.title && !hidden.has(command.command) && (!registered || registered.has(command.command)))
    .map((command) => ({ command: command.command, label: commandTitle(command) }));
}
