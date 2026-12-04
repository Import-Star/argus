// createStatusBarItem. Each item keeps its own state here and sends the whole item to the window page (changes in
// the same tick go out together); a click comes back as an event and runs the item's command in this host.
import type { Runtime } from "./runtime.ts";
import { markdownOrText, wireColor } from "./icons.ts";
import type { WireColor } from "./icons.ts";

interface CommandLike {
  command: string;
  title?: string;
  arguments?: unknown[];
}

export interface WireStatusItem {
  id: string;
  alignment: number;
  priority: number | undefined;
  seq: number;
  text: string;
  tooltip: string | undefined;
  clickable: boolean;
  color: WireColor | undefined;
  backgroundColor: WireColor | undefined;
  name: string | undefined;
  visible: boolean;
}

export interface StatusBarApi {
  createStatusBarItem(first?: number | string, second?: number, third?: number): Record<string, unknown>;
  // What the window page needs again after it reloads.
  snapshot(): WireStatusItem[];
  dispose(): void;
}

export function createStatusBar(runtime: Runtime, run: (command: string, args: unknown[]) => void): StatusBarApi {
  const items = new Map<string, { wire(): WireStatusItem; click(): void }>();
  let seq = 0;
  let anonymous = 0;

  const subscription = runtime.on("statusbar.click", (params: { id: string }) => items.get(params.id)?.click());

  return {
    createStatusBarItem(first, second, third) {
      // (alignment?, priority?) or (id, alignment?, priority?)
      const named = typeof first === "string";
      const id = named ? first : `status-${++anonymous}`;
      const alignment = (named ? second : first) as number | undefined;
      const priority = named ? third : second;
      const mySeq = ++seq;
      const state: Record<string, unknown> = { text: "", tooltip: undefined, command: undefined, color: undefined, backgroundColor: undefined, name: undefined, accessibilityInformation: undefined };
      let visible = false;
      let disposed = false;
      let queued = false;
      const wire = (): WireStatusItem => {
        const command = state.command as string | CommandLike | undefined;
        return {
          id,
          alignment: alignment ?? 1,
          priority,
          seq: mySeq,
          text: String(state.text ?? ""),
          tooltip: markdownOrText(state.tooltip),
          clickable: Boolean(command),
          color: wireColor(state.color),
          backgroundColor: wireColor(state.backgroundColor),
          name: state.name as string | undefined,
          visible
        };
      };
      const send = () => {
        if (!disposed && !queued) {
          queued = true;
          queueMicrotask(() => {
            queued = false;
            if (!disposed) {
              runtime.notify("statusbar.set", wire(), { ui: true });
            }
          });
        }
      };
      const item: Record<string, unknown> = {
        id,
        alignment: alignment ?? 1,
        priority,
        show() {
          if (!visible) {
            visible = true;
            send();
          }
        },
        hide() {
          if (visible) {
            visible = false;
            send();
          }
        },
        dispose() {
          if (!disposed) {
            disposed = true;
            items.delete(id);
            runtime.notify("statusbar.dispose", { id }, { ui: true });
          }
        }
      };
      for (const name of Object.keys(state)) {
        Object.defineProperty(item, name, {
          enumerable: true,
          get: () => state[name],
          set: (value: unknown) => {
            state[name] = value;
            // Nothing to draw for an item that was never shown.
            if (visible) {
              send();
            }
          }
        });
      }
      items.set(id, {
        wire,
        click() {
          const command = state.command as string | CommandLike | undefined;
          if (typeof command === "string") {
            run(command, []);
          } else if (command?.command) {
            run(command.command, command.arguments ?? []);
          }
        }
      });
      return item;
    },
    snapshot: () => [...items.values()].map((entry) => entry.wire()).filter((entry) => entry.visible),
    dispose() {
      subscription.dispose();
      items.clear();
    }
  };
}
