// Keyboard shortcuts: package.json `contributes.keybindings` entries ("ctrl+shift+p", mac: "cmd+shift+p") and the
// built-in ones, matched against a key event. Chords ("ctrl+k ctrl+s") are not supported.
export interface Chord {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: string;
}

export interface KeyInput {
  key: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  // Electron's before-input-event names.
  control?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}

const KEY_NAMES: Record<string, string> = { esc: "escape", return: "enter", del: "delete", space: " ", spacebar: " ", up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright", pageup: "pageup", pagedown: "pagedown" };

// "ctrlcmd" is Cmd on macOS and Ctrl elsewhere, as in VS Code.
export function parseChord(text: string, platform: NodeJS.Platform | string): Chord | undefined {
  const chord: Chord = { ctrl: false, shift: false, alt: false, meta: false, key: "" };
  const parts = text.trim().toLowerCase().split("+");
  if (parts.length === 0 || /\s/.test(text.trim())) {
    return undefined;
  }
  for (const part of parts) {
    if (part === "ctrl" || part === "control") {
      chord.ctrl = true;
    } else if (part === "shift") {
      chord.shift = true;
    } else if (part === "alt" || part === "option") {
      chord.alt = true;
    } else if (part === "cmd" || part === "meta" || part === "win" || part === "super") {
      chord.meta = true;
    } else if (part === "ctrlcmd") {
      if (platform === "darwin") {
        chord.meta = true;
      } else {
        chord.ctrl = true;
      }
    } else if (part) {
      chord.key = KEY_NAMES[part] ?? part;
    }
  }
  return chord.key ? chord : undefined;
}

export function chordMatches(chord: Chord, input: KeyInput): boolean {
  const key = input.key.toLowerCase();
  return (
    chord.key === key &&
    chord.ctrl === Boolean(input.ctrlKey ?? input.control) &&
    chord.shift === Boolean(input.shiftKey ?? input.shift) &&
    chord.alt === Boolean(input.altKey ?? input.alt) &&
    chord.meta === Boolean(input.metaKey ?? input.meta)
  );
}

export interface KeybindingContribution {
  command: string;
  key?: string;
  mac?: string;
  linux?: string;
  win?: string;
  when?: string;
  args?: unknown;
}

export interface Keybinding {
  command: string;
  chord: Chord;
  when?: string;
  args?: unknown;
  // Built into the window page rather than contributed by package.json.
  builtin?: boolean;
}

export const BUILTIN_KEYBINDINGS: ReadonlyArray<{ command: string; key: string }> = [
  { command: "argus.shell.commandPalette", key: "ctrlcmd+shift+p" },
  { command: "argus.shell.commandPalette", key: "f1" },
  { command: "argus.shell.closeTab", key: "ctrlcmd+w" },
  { command: "argus.shell.toggleSidebar", key: "ctrlcmd+b" },
  { command: "argus.shell.save", key: "ctrlcmd+s" },
  { command: "argus.desktop.openFile", key: "ctrlcmd+o" },
  { command: "argus.desktop.quickOpen", key: "ctrlcmd+p" },
  { command: "argus.desktop.newTerminal", key: "ctrl+shift+`" },
  { command: "argus.desktop.toggleTerminal", key: "ctrl+`" }
];

export function resolveKeybindings(contributions: readonly KeybindingContribution[] | undefined, platform: NodeJS.Platform | string): Keybinding[] {
  const out: Keybinding[] = [];
  for (const builtin of BUILTIN_KEYBINDINGS) {
    const chord = parseChord(builtin.key, platform);
    if (chord) {
      out.push({ command: builtin.command, chord, builtin: true });
    }
  }
  for (const entry of contributions ?? []) {
    const text = (platform === "darwin" ? entry.mac : platform === "win32" ? entry.win : entry.linux) ?? entry.key;
    const chord = text ? parseChord(text, platform) : undefined;
    if (chord && entry.command) {
      out.push({ command: entry.command, chord, when: entry.when, args: entry.args });
    }
  }
  return out;
}

// While a terminal has the focus the shell program gets the keys (Ctrl+W deletes a word, Ctrl+S and Ctrl+O mean
// things to readline). The app keeps only the shortcuts a shell has no use for: those with Shift, the Cmd ones on
// macOS, and the function keys.
export function terminalKeepsKey(chord: Chord, platform: NodeJS.Platform | string): boolean {
  if (chord.shift || /^f\d+$/.test(chord.key)) {
    return false;
  }
  // Ctrl+` hides the terminal panel and Ctrl+P is Go to File, from inside a terminal too (VS Code skips the shell for
  // both; readline reaches its previous command with the up arrow as well). Ctrl+Shift+` is the Shift rule above.
  if (!chord.meta && chord.ctrl && (chord.key === "`" || chord.key === "p")) {
    return false;
  }
  return !(platform === "darwin" && chord.meta);
}
