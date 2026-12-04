// showQuickPick, createQuickPick, showInputBox and showWorkspaceFolderPick. The window page draws one overlay and
// reports what the user does; everything is correlated by an id, and items go over as numbers (handles) so the
// caller gets back its own objects.
import type { Runtime } from "./runtime.ts";
import { HandleTable } from "./handles.ts";
import { wireIcon } from "./icons.ts";
import type { WireIcon } from "./icons.ts";
import { EventEmitter } from "./types.ts";
import type { IDisposable } from "./types.ts";

const SEPARATOR = -1;

interface ItemLike {
  label: string;
  kind?: number;
  description?: string;
  detail?: string;
  picked?: boolean;
  alwaysShow?: boolean;
  iconPath?: unknown;
  buttons?: ButtonLike[];
}
interface ButtonLike {
  iconPath?: unknown;
  tooltip?: string;
}
type RawItem = string | ItemLike;

export interface WireQuickItem {
  handle: number;
  label: string;
  description?: string;
  detail?: string;
  separator?: boolean;
  picked?: boolean;
  alwaysShow?: boolean;
  icon?: WireIcon;
  buttons?: Array<{ icon?: WireIcon; tooltip?: string }>;
}

export function toWireItem(raw: RawItem, table: HandleTable<RawItem>): WireQuickItem {
  const handle = table.handleFor(raw);
  if (typeof raw === "string") {
    return { handle, label: raw };
  }
  return {
    handle,
    label: raw.label,
    description: raw.description,
    detail: raw.detail,
    separator: raw.kind === SEPARATOR ? true : undefined,
    picked: raw.picked,
    alwaysShow: raw.alwaysShow,
    icon: wireIcon(raw.iconPath),
    buttons: raw.buttons?.map((button) => ({ icon: wireIcon(button.iconPath), tooltip: button.tooltip }))
  };
}

const wireButtons = (buttons: readonly ButtonLike[]) => buttons.map((button) => ({ icon: wireIcon(button.iconPath), tooltip: button.tooltip }));

type Patch = Record<string, unknown>;

class QuickPickImpl<T extends RawItem = RawItem> {
  private readonly runtime: Runtime;
  private readonly onDispose: () => void;
  readonly id: string;
  private readonly table = new HandleTable<RawItem>();
  private readonly props: Record<string, unknown> = { value: "", enabled: true, busy: false, ignoreFocusOut: false, canSelectMany: false, matchOnDescription: false, matchOnDetail: false, buttons: [] };
  private itemsList: T[] = [];
  private active: T[] = [];
  private selected: T[] = [];
  private visible = false;
  private disposed = false;
  private patch: Patch | undefined;
  private readonly accept = new EventEmitter<void>();
  private readonly hide_ = new EventEmitter<void>();
  private readonly changeValue = new EventEmitter<string>();
  private readonly changeActive = new EventEmitter<T[]>();
  private readonly changeSelection = new EventEmitter<T[]>();
  private readonly triggerButton = new EventEmitter<ButtonLike>();
  private readonly triggerItemButton = new EventEmitter<{ button: ButtonLike; item: T }>();

  constructor(runtime: Runtime, id: string, onDispose: () => void) {
    this.runtime = runtime;
    this.id = id;
    this.onDispose = onDispose;
  }

  // What the caller sees.
  get api(): Record<string, unknown> {
    const self = this;
    const prop = (name: string) => ({ get: () => self.props[name], set: (value: unknown) => self.setProp(name, value), enumerable: true });
    const object: Record<string, unknown> = {
      onDidAccept: this.accept.event,
      onDidHide: this.hide_.event,
      onDidChangeValue: this.changeValue.event,
      onDidChangeActive: this.changeActive.event,
      onDidChangeSelection: this.changeSelection.event,
      onDidTriggerButton: this.triggerButton.event,
      onDidTriggerItemButton: this.triggerItemButton.event,
      show: () => this.show(),
      hide: () => this.hideNow(),
      dispose: () => this.dispose()
    };
    for (const name of ["value", "placeholder", "title", "step", "totalSteps", "enabled", "busy", "ignoreFocusOut", "canSelectMany", "matchOnDescription", "matchOnDetail", "buttons"]) {
      Object.defineProperty(object, name, prop(name));
    }
    Object.defineProperty(object, "items", {
      enumerable: true,
      get: () => this.itemsList,
      set: (items: T[]) => {
        this.itemsList = [...items];
        this.active = [];
        this.queue({ items: this.itemsList.map((item) => toWireItem(item, this.table)) });
      }
    });
    Object.defineProperty(object, "activeItems", {
      enumerable: true,
      get: () => this.active,
      set: (items: T[]) => {
        this.active = [...items];
        this.queue({ active: this.active.map((item) => this.table.handleFor(item)) });
      }
    });
    Object.defineProperty(object, "selectedItems", {
      enumerable: true,
      get: () => this.selected,
      set: (items: T[]) => {
        this.selected = [...items];
        this.queue({ selected: this.selected.map((item) => this.table.handleFor(item)) });
      }
    });
    return object;
  }

  private setProp(name: string, value: unknown): void {
    this.props[name] = value;
    this.queue({ [name]: name === "buttons" ? wireButtons((value as ButtonLike[]) ?? []) : value });
  }

  // Changes made in the same tick go out together.
  private queue(patch: Patch): void {
    if (!this.visible || this.disposed) {
      return;
    }
    if (!this.patch) {
      this.patch = {};
      queueMicrotask(() => {
        const send = this.patch;
        this.patch = undefined;
        if (send && this.visible) {
          this.runtime.notify("quickinput.update", { id: this.id, patch: send }, { ui: true });
        }
      });
    }
    Object.assign(this.patch, patch);
  }

  // Every property as the window page needs it to open the overlay.
  private state(): Patch {
    return {
      ...this.props,
      buttons: wireButtons((this.props.buttons as ButtonLike[]) ?? []),
      items: this.itemsList.map((item) => toWireItem(item, this.table)),
      active: this.active.map((item) => this.table.handleFor(item)),
      selected: this.selected.map((item) => this.table.handleFor(item))
    };
  }

  show(): void {
    if (this.disposed) {
      return;
    }
    this.visible = true;
    this.patch = undefined;
    this.runtime.notify("quickinput.show", { id: this.id, kind: "pick", state: this.state() }, { ui: true });
  }

  hideNow(): void {
    if (this.visible) {
      this.visible = false;
      this.runtime.notify("quickinput.hide", { id: this.id }, { ui: true });
      this.hide_.fire();
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.hideNow();
    this.disposed = true;
    for (const emitter of [this.accept, this.hide_, this.changeValue, this.changeActive, this.changeSelection, this.triggerButton, this.triggerItemButton]) {
      emitter.dispose();
    }
    this.onDispose();
  }

  // What the user did in the window page.
  handle(event: { type: string; value?: string; handles?: number[]; item?: number; index?: number }): void {
    switch (event.type) {
      case "value":
        this.props.value = event.value ?? "";
        this.changeValue.fire(this.props.value as string);
        break;
      case "active":
        this.active = this.table.getAll(event.handles) as T[];
        this.changeActive.fire([...this.active]);
        break;
      case "selection":
        this.selected = this.table.getAll(event.handles) as T[];
        this.changeSelection.fire([...this.selected]);
        break;
      case "accept":
        this.selected = this.table.getAll(event.handles) as T[];
        this.changeSelection.fire([...this.selected]);
        this.accept.fire();
        break;
      case "button": {
        const button = ((this.props.buttons as ButtonLike[]) ?? [])[event.index ?? -1];
        if (button) {
          this.triggerButton.fire(button);
        }
        break;
      }
      case "itemButton": {
        const item = this.table.get(event.item ?? -1) as T | undefined;
        const button = typeof item === "object" ? item?.buttons?.[event.index ?? -1] : undefined;
        if (item && button) {
          this.triggerItemButton.fire({ button, item });
        }
        break;
      }
      case "hide":
        if (this.visible) {
          this.visible = false;
          this.hide_.fire();
        }
        break;
      default:
        break;
    }
  }
}

interface InputOptions {
  title?: string;
  value?: string;
  valueSelection?: [number, number];
  prompt?: string;
  placeHolder?: string;
  password?: boolean;
  ignoreFocusOut?: boolean;
  validateInput?: (value: string) => string | { message: string; severity?: number } | undefined | null | PromiseLike<string | { message: string; severity?: number } | undefined | null>;
}

interface Token {
  isCancellationRequested: boolean;
  onCancellationRequested(listener: () => unknown): IDisposable;
}

export interface QuickInputApi {
  showQuickPick(items: RawItem[] | PromiseLike<RawItem[]>, options?: Record<string, any>, token?: Token): Promise<unknown>;
  createQuickPick(): Record<string, unknown>;
  showInputBox(options?: InputOptions, token?: Token): Promise<string | undefined>;
  showWorkspaceFolderPick(options?: { placeHolder?: string }): Promise<unknown>;
  dispose(): void;
}

export function createQuickInput(runtime: Runtime, folders: () => ReadonlyArray<{ name: string; uri: { fsPath: string } }> | undefined): QuickInputApi {
  let counter = 0;
  const picks = new Map<string, QuickPickImpl>();
  const inputs = new Map<string, (event: { type: string; value?: string }) => void>();

  const subscription = runtime.on("quickinput.event", (event: { id: string; type: string }) => {
    picks.get(event.id)?.handle(event);
    inputs.get(event.id)?.(event);
  });

  const makePick = (): QuickPickImpl => {
    const id = `qp-${++counter}`;
    const pick = new QuickPickImpl(runtime, id, () => void picks.delete(id));
    picks.set(id, pick);
    return pick;
  };

  async function showQuickPick(source: RawItem[] | PromiseLike<RawItem[]>, options: Record<string, any> = {}, token?: Token): Promise<unknown> {
    const pick = makePick();
    const api = pick.api as Record<string, any>;
    api.placeholder = options.placeHolder;
    api.title = options.title;
    api.canSelectMany = Boolean(options.canPickMany);
    api.matchOnDescription = Boolean(options.matchOnDescription);
    api.matchOnDetail = Boolean(options.matchOnDetail);
    api.ignoreFocusOut = Boolean(options.ignoreFocusOut);
    return new Promise<unknown>((resolve) => {
      let settled = false;
      const cancel = token?.onCancellationRequested(() => finish(undefined));
      const finish = (value: unknown) => {
        if (!settled) {
          settled = true;
          cancel?.dispose();
          pick.dispose();
          resolve(value);
        }
      };
      const load = (list: RawItem[]) => {
        api.items = list;
        const picked = list.filter((item) => typeof item === "object" && item.picked);
        if (api.canSelectMany) {
          api.selectedItems = picked;
        } else if (picked.length) {
          api.activeItems = picked.slice(0, 1);
        }
      };
      api.onDidAccept(() => {
        // Enter with nothing to pick (the filter matches nothing) does not close a single pick, as in VS Code.
        if (!api.canSelectMany && api.selectedItems.length === 0) {
          return;
        }
        finish(api.canSelectMany ? [...api.selectedItems] : api.selectedItems[0]);
      });
      api.onDidHide(() => finish(undefined));
      if (typeof options.onDidSelectItem === "function") {
        api.onDidChangeActive((items: RawItem[]) => items[0] && options.onDidSelectItem(items[0]));
      }
      if (token?.isCancellationRequested) {
        finish(undefined);
        return;
      }
      if (source && typeof (source as PromiseLike<RawItem[]>).then === "function") {
        api.busy = true;
        pick.show();
        (source as PromiseLike<RawItem[]>).then(
          (list) => {
            if (!settled) {
              load(list);
              api.busy = false;
            }
          },
          () => finish(undefined)
        );
      } else {
        load(source as RawItem[]);
        pick.show();
      }
    });
  }

  async function showInputBox(options: InputOptions = {}, token?: Token): Promise<string | undefined> {
    const id = `ib-${++counter}`;
    return new Promise<string | undefined>((resolve) => {
      let settled = false;
      let latest = options.value ?? "";
      // Validation answers can arrive out of order; only the newest one is shown.
      let sequence = 0;
      const cancel = token?.onCancellationRequested(() => finish(undefined));
      const finish = (value: string | undefined) => {
        if (settled) {
          return;
        }
        settled = true;
        cancel?.dispose();
        inputs.delete(id);
        runtime.notify("quickinput.hide", { id }, { ui: true });
        resolve(value);
      };
      const validate = async (value: string): Promise<boolean> => {
        const mine = ++sequence;
        let message: string | { message: string; severity?: number } | undefined | null;
        try {
          message = options.validateInput ? await options.validateInput(value) : undefined;
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        if (mine !== sequence || settled) {
          return false;
        }
        const text = typeof message === "string" ? message : message?.message;
        // vscode.InputBoxValidationSeverity: Info 1, Warning 2, Error 3.
        const severity = typeof message === "object" && message ? message.severity ?? 3 : 3;
        runtime.notify("quickinput.update", { id, patch: { validation: text ? { message: text, severity } : undefined } }, { ui: true });
        return !text || severity < 3;
      };
      inputs.set(id, (event) => {
        if (event.type === "value") {
          latest = event.value ?? "";
          void validate(latest);
        } else if (event.type === "accept") {
          latest = event.value ?? latest;
          void validate(latest).then((ok) => ok && finish(latest));
        } else if (event.type === "hide") {
          finish(undefined);
        }
      });
      if (token?.isCancellationRequested) {
        finish(undefined);
        return;
      }
      runtime.notify(
        "quickinput.show",
        { id, kind: "input", state: { title: options.title, value: latest, valueSelection: options.valueSelection, prompt: options.prompt, placeholder: options.placeHolder, password: Boolean(options.password), ignoreFocusOut: Boolean(options.ignoreFocusOut) } },
        { ui: true }
      );
      if (options.validateInput) {
        void validate(latest);
      }
    });
  }

  return {
    showQuickPick,
    createQuickPick: () => makePick().api,
    showInputBox,
    async showWorkspaceFolderPick(options) {
      const list = folders() ?? [];
      if (list.length === 0) {
        return undefined;
      }
      const items = list.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder }));
      const picked = (await showQuickPick(items, { placeHolder: options?.placeHolder })) as (typeof items)[number] | undefined;
      return picked?.folder;
    },
    dispose() {
      subscription.dispose();
      for (const pick of [...picks.values()]) {
        pick.dispose();
      }
    }
  };
}
