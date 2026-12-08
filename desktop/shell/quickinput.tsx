// The quick pick / input box overlay, and the command palette (which is a quick pick the window page owns).
import { useEffect, useRef } from "preact/hooks";
import { filterHandles } from "../shared/quickFilter.ts";
import { paletteEntries } from "../shared/menus.ts";
import { SHELL_ACTION_TITLES, shellActions } from "./actions.ts";
import { sendEvent } from "./bridge.ts";
import { Codicon, Label } from "./icons.tsx";
import { changed, contextLookup, state } from "./store.ts";
import type { QuickItem, QuickState, ShellPick } from "./store.ts";

const BLANK: Omit<QuickState, "id" | "owner" | "kind"> = { value: "", busy: false, enabled: true, ignoreFocusOut: false, canSelectMany: false, matchOnDescription: false, matchOnDetail: false, buttons: [], items: [], active: [], selected: [] };

const send = (q: QuickState, type: string, extra: Record<string, unknown> = {}) => {
  if (q.owner === "host") {
    sendEvent("quickinput.event", { id: q.id, type, ...extra });
  }
};

const visible = (q: QuickState): number[] => filterHandles(q.items, q.value, q);
const selectable = (q: QuickState): number[] => {
  const separators = new Set(q.items.filter((item) => item.separator).map((item) => item.handle));
  return visible(q).filter((handle) => !separators.has(handle));
};

function setActive(q: QuickState, active: number[]): void {
  q.active = active;
  send(q, "active", { handles: active });
}

function firstActive(q: QuickState): void {
  const [first] = selectable(q);
  setActive(q, first === undefined ? [] : [first]);
}

// Closes the overlay without telling anybody (the owner already knows).
function closeQuiet(): void {
  state.quick = undefined;
  changed();
}

// The user closed it: the owner is told.
export function dismiss(): void {
  const q = state.quick;
  if (q) {
    send(q, "hide");
    closeQuiet();
  }
}

// ---- the command palette ----------------------------------------------------------------------------------------

let paletteTargets: string[] = [];

export function openPalette(): void {
  if (state.quick?.owner === "host") {
    send(state.quick, "hide");
  }
  const entries = [
    ...paletteEntries(state.contributes, contextLookup()),
    ...Object.entries(SHELL_ACTION_TITLES).map(([command, label]) => ({ command, label }))
  ];
  paletteTargets = entries.map((entry) => entry.command);
  const items = entries.map((entry, index) => ({ handle: index, label: entry.label }));
  state.quick = { ...BLANK, id: "palette", owner: "shell", kind: "pick", placeholder: "Type the name of a command to run", items, active: items.length ? [0] : [] };
  changed();
}

// Shows a pick the page answers itself.
export function openShellPick(options: { id: string; placeholder: string; items: QuickItem[]; pick: ShellPick }): void {
  if (state.quick?.owner === "host") {
    send(state.quick, "hide");
  }
  const first = options.items.find((item) => !item.separator);
  state.quick = { ...BLANK, id: options.id, owner: "shell", kind: "pick", placeholder: options.placeholder, items: options.items, active: first ? [first.handle] : [], shellPick: options.pick };
  changed();
}

// A pick with a `search` whose answers changed (Go to File got its file list): shows the items for what is typed now.
export function refreshShellPick(id: string, patch: { placeholder?: string; busy?: boolean } = {}): void {
  const q = state.quick;
  if (!q || q.id !== id || !q.shellPick?.search) {
    return;
  }
  Object.assign(q, patch);
  q.items = q.shellPick.search(q.value);
  firstActive(q);
  changed();
}

export function runKeybindingCommand(command: string, args?: unknown): void {
  const action = shellActions.get(command);
  if (command === "argus.shell.commandPalette") {
    openPalette();
  } else if (action) {
    action();
  } else {
    sendEvent("command.run", { command, args: Array.isArray(args) ? args : args === undefined ? [] : [args] });
  }
}

// ---- events from the extension host -------------------------------------------------------------------------------

export function handleQuickEvent(name: string, params: any): boolean {
  switch (name) {
    case "quickinput.show": {
      const previous = state.quick;
      if (previous?.owner === "host" && previous.id !== params.id) {
        send(previous, "hide");
      }
      const incoming = params.state ?? {};
      const next: QuickState = { ...BLANK, ...incoming, id: params.id, owner: "host", kind: params.kind, value: incoming.value ?? "", items: incoming.items ?? [], buttons: incoming.buttons ?? [], active: incoming.active ?? [], selected: incoming.selected ?? [] };
      state.quick = next;
      if (next.kind === "pick" && next.active.length === 0) {
        firstActive(next);
      }
      changed();
      return true;
    }
    case "quickinput.update": {
      const q = state.quick;
      if (q && q.id === params.id) {
        const patch = params.patch ?? {};
        Object.assign(q, patch);
        if (patch.items && !patch.active) {
          firstActive(q);
        }
        changed();
      }
      return true;
    }
    case "quickinput.hide":
      if (state.quick?.id === params.id) {
        closeQuiet();
      }
      return true;
    default:
      return false;
  }
}

// ---- the overlay ------------------------------------------------------------------------------------------------

function accept(q: QuickState, newWindow = false): void {
  if (q.kind === "input") {
    send(q, "accept", { value: q.value });
    return;
  }
  if (q.shellPick) {
    const handle = q.active[0];
    const pick = q.shellPick;
    closeQuiet();
    if (handle !== undefined || pick.search) {
      pick.accept(handle ?? -1, { newWindow, value: q.value });
    }
    return;
  }
  if (q.owner === "shell") {
    const command = paletteTargets[q.active[0]];
    closeQuiet();
    if (command) {
      runKeybindingCommand(command);
    }
    return;
  }
  send(q, "accept", { handles: q.canSelectMany ? q.selected : q.active.slice(0, 1) });
}

function toggle(q: QuickState, handle: number): void {
  q.selected = q.selected.includes(handle) ? q.selected.filter((entry) => entry !== handle) : [...q.selected, handle];
  send(q, "selection", { handles: q.selected });
  changed();
}

// Text with the matched letters (half-open ranges, in order) marked.
function Highlighted({ text, ranges }: { text: string; ranges: Array<[number, number]> }) {
  const parts: Array<{ text: string; hit: boolean }> = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) {
      parts.push({ text: text.slice(at, start), hit: false });
    }
    parts.push({ text: text.slice(start, end), hit: true });
    at = end;
  }
  if (at < text.length) {
    parts.push({ text: text.slice(at), hit: false });
  }
  return <>{parts.map((part) => (part.hit ? <span class="quick-highlight">{part.text}</span> : <span>{part.text}</span>))}</>;
}

function QuickBox({ q }: { q: QuickState }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    // A webview frame that had the focus can take it back while the overlay mounts.
    const retry = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(retry);
  }, [q.id]);
  const shown = q.kind === "pick" ? visible(q) : [];
  const byHandle = new Map(q.items.map((item) => [item.handle, item]));
  const move = (delta: number) => {
    const list = selectable(q);
    if (list.length === 0) {
      return;
    }
    const at = list.indexOf(q.active[0]);
    setActive(q, [list[(at + delta + list.length) % list.length]]);
    changed();
  };
  return (
    <div class="quick-backdrop" onMouseDown={() => !q.ignoreFocusOut && dismiss()}>
      <div class="quick" role="dialog" aria-label={q.title ?? q.placeholder} onMouseDown={(event) => event.stopPropagation()}>
        {q.title || q.buttons.length ? (
          <div class="quick-title">
            <span>{q.title}{q.step ? ` (${q.step}${q.totalSteps ? `/${q.totalSteps}` : ""})` : ""}</span>
            <span class="spacer" />
            {q.buttons.map((button, index) => (
              <button class="icon-button" title={button.tooltip} onClick={() => send(q, "button", { index })}>
                {button.icon ? <Codicon id={button.icon.id} /> : button.tooltip}
              </button>
            ))}
          </div>
        ) : null}
        <input
          ref={input}
          class="quick-input"
          type={(q.password ? "password" : "text") as "text"}
          value={q.value}
          placeholder={q.placeholder}
          disabled={!q.enabled}
          aria-label={q.placeholder ?? q.prompt ?? q.title}
          onInput={(event) => {
            q.value = (event.currentTarget as HTMLInputElement).value;
            send(q, "value", { value: q.value });
            if (q.kind === "pick" && q.shellPick?.search) {
              q.items = q.shellPick.search(q.value);
            }
            if (q.kind === "pick") {
              firstActive(q);
            }
            changed();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              dismiss();
            } else if (event.key === "Enter") {
              event.preventDefault();
              accept(q, event.ctrlKey || event.metaKey);
            } else if (q.kind === "pick" && event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            } else if (q.kind === "pick" && event.key === "ArrowUp") {
              event.preventDefault();
              move(-1);
            } else if (q.kind === "pick" && q.canSelectMany && event.key === " " && q.value === "" && q.active.length) {
              event.preventDefault();
              toggle(q, q.active[0]);
            }
          }}
        />
        {q.busy ? <div class="quick-busy" /> : null}
        {q.kind === "input" && q.prompt ? <div class="quick-prompt">{q.prompt}</div> : null}
        {q.validation ? <div class={`quick-validation severity-${q.validation.severity}`}>{q.validation.message}</div> : null}
        {q.kind === "pick" ? (
          <div class="quick-list" role="listbox">
            {shown.length === 0 && !q.busy ? <div class="quick-empty">No results</div> : null}
            {shown.map((handle) => {
              const item = byHandle.get(handle);
              if (!item) {
                return null;
              }
              if (item.separator) {
                return <div class="quick-separator" key={handle}>{item.label}</div>;
              }
              return (
                <div
                  key={handle}
                  class={`quick-item${q.active.includes(handle) ? " active" : ""}`}
                  role="option"
                  aria-selected={q.active.includes(handle)}
                  onClick={(event) => {
                    if (q.canSelectMany) {
                      setActive(q, [handle]);
                      toggle(q, handle);
                    } else {
                      setActive(q, [handle]);
                      accept(q, event.ctrlKey || event.metaKey);
                    }
                  }}
                  onMouseMove={() => {
                    if (q.active[0] !== handle) {
                      setActive(q, [handle]);
                      changed();
                    }
                  }}
                >
                  {q.canSelectMany ? <input type="checkbox" tabIndex={-1} checked={q.selected.includes(handle)} onClick={(event) => event.stopPropagation()} onChange={() => toggle(q, handle)} /> : null}
                  {item.icon ? <Codicon id={item.icon.id} color={item.icon.color} /> : null}
                  <div class="quick-text">
                    <div class="quick-label">
                      {item.labelRanges ? <Highlighted text={item.label} ranges={item.labelRanges} /> : <Label text={item.label} />}
                      {item.description ? <span class="quick-description">{item.descriptionRanges ? <Highlighted text={item.description} ranges={item.descriptionRanges} /> : item.description}</span> : null}
                    </div>
                    {item.detail ? <div class="quick-detail">{item.detail}</div> : null}
                  </div>
                  {(item.buttons ?? []).map((button, index) => (
                    <button
                      class="icon-button"
                      title={button.tooltip}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (q.shellPick) {
                          const pick = q.shellPick;
                          closeQuiet();
                          pick.button?.(handle, index);
                        } else {
                          send(q, "itemButton", { item: handle, index });
                        }
                      }}
                    >
                      {button.icon ? <Codicon id={button.icon.id} /> : button.tooltip}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function QuickInput() {
  const q = state.quick;
  return q ? <QuickBox key={q.id} q={q} /> : null;
}
