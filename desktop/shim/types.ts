// Value types of the vscode API: plain re-implementations. Erasable TypeScript only (no enums, namespaces or
// parameter properties) so node can run these files directly in tests.
import { URI, Utils } from "vscode-uri";

export interface IDisposable {
  dispose(): unknown;
}

export class Disposable implements IDisposable {
  private callOnDispose: (() => unknown) | undefined;

  constructor(callOnDispose: () => unknown) {
    this.callOnDispose = callOnDispose;
  }

  static from(...disposables: IDisposable[]): Disposable {
    return new Disposable(() => {
      for (const disposable of disposables) {
        disposable.dispose();
      }
    });
  }

  dispose(): void {
    const call = this.callOnDispose;
    this.callOnDispose = undefined;
    call?.();
  }
}

export type Listener<T> = (event: T) => unknown;
export type Event<T> = (listener: Listener<T>, thisArgs?: unknown, disposables?: IDisposable[]) => Disposable;

// Reports errors from listeners instead of letting one listener stop the rest. Set by the shim.
let reportListenerError: (error: unknown) => void = (error) => console.error(error);
export function setListenerErrorReporter(report: (error: unknown) => void): void {
  reportListenerError = report;
}

export class EventEmitter<T> {
  private listeners: Array<{ listener: Listener<T>; thisArgs?: unknown }> = [];
  private disposed = false;

  readonly event: Event<T> = (listener, thisArgs, disposables) => {
    if (this.disposed) {
      return new Disposable(() => {});
    }
    const entry = { listener, thisArgs };
    this.listeners.push(entry);
    const disposable = new Disposable(() => {
      this.listeners = this.listeners.filter((candidate) => candidate !== entry);
    });
    disposables?.push(disposable);
    return disposable;
  };

  fire(data: T): void {
    for (const { listener, thisArgs } of [...this.listeners]) {
      try {
        listener.call(thisArgs, data);
      } catch (error) {
        reportListenerError(error);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.listeners = [];
  }
}

// vscode-uri has the same semantics as VS Code's own Uri (it is where that code lives); only joinPath is a
// static on vscode.Uri but a separate Utils function in the package.
export const Uri = URI as typeof URI & { joinPath(base: URI, ...pathSegments: string[]): URI };
if (!(Uri as { joinPath?: unknown }).joinPath) {
  Object.defineProperty(Uri, "joinPath", { value: (base: URI, ...segments: string[]) => Utils.joinPath(base, ...segments), configurable: true, writable: true });
}
export type UriType = URI;

export class Position {
  readonly line: number;
  readonly character: number;

  constructor(line: number, character: number) {
    this.line = line;
    this.character = character;
  }

  isEqual(other: Position): boolean {
    return this.line === other.line && this.character === other.character;
  }

  isBefore(other: Position): boolean {
    return this.line < other.line || (this.line === other.line && this.character < other.character);
  }

  isBeforeOrEqual(other: Position): boolean {
    return this.isBefore(other) || this.isEqual(other);
  }

  isAfter(other: Position): boolean {
    return !this.isBeforeOrEqual(other);
  }

  compareTo(other: Position): number {
    return this.line - other.line || this.character - other.character;
  }

  with(line?: number, character?: number): Position {
    return new Position(line ?? this.line, character ?? this.character);
  }
}

export class Range {
  readonly start: Position;
  readonly end: Position;

  constructor(startLine: number | Position, startCharacter: number | Position, endLine?: number, endCharacter?: number) {
    const start = typeof startLine === "number" ? new Position(startLine, startCharacter as number) : startLine;
    const end = typeof startLine === "number" ? new Position(endLine as number, endCharacter as number) : (startCharacter as Position);
    if (end.isBefore(start)) {
      this.start = end;
      this.end = start;
    } else {
      this.start = start;
      this.end = end;
    }
  }

  get isEmpty(): boolean {
    return this.start.isEqual(this.end);
  }

  get isSingleLine(): boolean {
    return this.start.line === this.end.line;
  }

  contains(positionOrRange: Position | Range): boolean {
    if (positionOrRange instanceof Range) {
      return this.contains(positionOrRange.start) && this.contains(positionOrRange.end);
    }
    return positionOrRange.isBeforeOrEqual(this.end) && this.start.isBeforeOrEqual(positionOrRange);
  }

  isEqual(other: Range): boolean {
    return this.start.isEqual(other.start) && this.end.isEqual(other.end);
  }

  with(start?: Position, end?: Position): Range {
    return new Range(start ?? this.start, end ?? this.end);
  }
}

export class Selection extends Range {
  readonly anchor: Position;
  readonly active: Position;

  constructor(anchorLine: number | Position, anchorCharacter: number | Position, activeLine?: number, activeCharacter?: number) {
    const anchor = typeof anchorLine === "number" ? new Position(anchorLine, anchorCharacter as number) : anchorLine;
    const active = typeof anchorLine === "number" ? new Position(activeLine as number, activeCharacter as number) : (anchorCharacter as Position);
    super(anchor, active);
    this.anchor = anchor;
    this.active = active;
  }

  get isReversed(): boolean {
    return this.anchor.isAfter(this.active);
  }
}

export class ThemeColor {
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }
}

export class ThemeIcon {
  static readonly File = new ThemeIcon("file");
  static readonly Folder = new ThemeIcon("folder");
  readonly id: string;
  readonly color?: ThemeColor;

  constructor(id: string, color?: ThemeColor) {
    this.id = id;
    this.color = color;
  }
}

export class MarkdownString {
  value: string;
  isTrusted?: boolean | { enabledCommands: readonly string[] };
  supportThemeIcons?: boolean;
  supportHtml?: boolean;
  baseUri?: URI;

  constructor(value = "", supportThemeIcons = false) {
    this.value = value;
    this.supportThemeIcons = supportThemeIcons;
  }

  appendText(value: string): MarkdownString {
    this.value += value.replace(/[\\`*_{}[\]()#+\-.!<>~|]/g, "\\$&").replace(/\n/g, "\n\n");
    return this;
  }

  appendMarkdown(value: string): MarkdownString {
    this.value += value;
    return this;
  }

  appendCodeblock(code: string, language = ""): MarkdownString {
    this.value += `\n\`\`\`${language}\n${code}\n\`\`\`\n`;
    return this;
  }
}

export class TreeItem {
  label?: string | { label: string };
  resourceUri?: URI;
  collapsibleState?: number;
  id?: string;
  iconPath?: unknown;
  description?: string | boolean;
  tooltip?: string | MarkdownString;
  command?: { command: string; title: string; arguments?: unknown[] };
  contextValue?: string;

  constructor(labelOrUri: string | { label: string } | URI, collapsibleState = 0) {
    if (labelOrUri instanceof URI) {
      this.resourceUri = labelOrUri;
    } else {
      this.label = labelOrUri;
    }
    this.collapsibleState = collapsibleState;
  }
}

export class RelativePattern {
  baseUri: URI;
  base: string;
  pattern: string;

  constructor(base: string | URI | { uri: URI }, pattern: string) {
    this.baseUri = typeof base === "string" ? URI.file(base) : base instanceof URI ? base : base.uri;
    this.base = this.baseUri.fsPath;
    this.pattern = pattern;
  }
}

export class TabInputWebview {
  readonly viewType: string;

  constructor(viewType: string) {
    this.viewType = viewType;
  }
}

export class TabInputText {
  readonly uri: URI;

  constructor(uri: URI) {
    this.uri = uri;
  }
}

export class TabInputTerminal {}

export class CancellationTokenSource {
  private readonly emitter = new EventEmitter<void>();
  private cancelled = false;
  readonly token = {
    get isCancellationRequested(): boolean {
      return false;
    },
    onCancellationRequested: this.emitter.event
  };

  constructor() {
    const source = this;
    Object.defineProperty(this.token, "isCancellationRequested", { get: () => source.cancelled });
  }

  cancel(): void {
    if (!this.cancelled) {
      this.cancelled = true;
      this.emitter.fire();
    }
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

// Classes the shim implements. Every other class @types/vscode declares throws when constructed.
export const implementedClasses = {
  Disposable,
  EventEmitter,
  Uri,
  Position,
  Range,
  Selection,
  ThemeColor,
  ThemeIcon,
  MarkdownString,
  TreeItem,
  RelativePattern,
  TabInputWebview,
  TabInputText,
  TabInputTerminal,
  CancellationTokenSource
};
