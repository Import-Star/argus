// TextDocument for the shim: the text, its line index, and the position/offset maths, with no knowledge of the
// window page. Text is kept with "\n" line breaks; `eol` says what the file (and so the API) uses, so
// getText()/offsets count "\r\n" as two characters like VS Code, and a save writes the file's own line ending back.
import path from "node:path";
import { languageIdFor } from "../shared/languages.ts";
import { Position, Range } from "./types.ts";
import type { UriType } from "./types.ts";

export type Eol = "\n" | "\r\n";

// The line ending most lines use ("\r\n" only when more lines end that way than with a bare "\n").
export function detectEol(raw: string): Eol {
  let crlf = 0;
  let lf = 0;
  for (let index = raw.indexOf("\n"); index >= 0; index = raw.indexOf("\n", index + 1)) {
    if (index > 0 && raw[index - 1] === "\r") {
      crlf++;
    } else {
      lf++;
    }
  }
  return crlf > lf ? "\r\n" : "\n";
}

// "\r\n" and a lone "\r" become "\n".
export function normaliseEol(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

export interface ContentChange {
  range: Range;
  rangeOffset: number;
  rangeLength: number;
  text: string;
}

export interface TextLine {
  readonly lineNumber: number;
  readonly text: string;
  readonly range: Range;
  readonly rangeIncludingLineBreak: Range;
  readonly firstNonWhitespaceCharacterIndex: number;
  readonly isEmptyOrWhitespace: boolean;
}

// What the editor reports: a replaced range in the document as it was before the change.
export interface RawEdit {
  from: { line: number; character: number };
  to: { line: number; character: number };
  text: string;
}

const DEFAULT_WORD = /(-?\d*\.\d\w*)|([^`~!@#$%^&*()\-=+[{\]}\\|;:'",.<>/?\s]+)/g;

// LF=1, CRLF=2: vscode.EndOfLine.
export const EndOfLine = { LF: 1, CRLF: 2 } as const;

export class TextDocumentImpl {
  readonly uri: UriType;
  readonly isUntitled: boolean;
  readonly encoding = "utf8";
  languageId: string;
  version = 1;
  isClosed = false;
  // The version that is on disk (untitled documents have none).
  savedVersion: number | undefined;
  // The text (LF form) as it was when saved or loaded: undoing back to it makes the document clean again, as in VS Code.
  savedText: string | undefined;
  // The file's contents as this document last read or wrote them; a save compares the disk with it to spot outside changes.
  diskRaw: string | undefined;
  // A BOM at the start of the file, written back on save.
  bom = false;
  private text: string;
  private lineStarts: number[] | undefined;
  private eolValue: Eol;
  // Wired by whoever owns the document.
  saveHandler: ((document: TextDocumentImpl) => Promise<boolean>) | undefined;

  constructor(uri: UriType, raw: string, options: { languageId?: string; untitled?: boolean } = {}) {
    this.uri = uri;
    this.isUntitled = Boolean(options.untitled);
    this.languageId = options.languageId ?? languageIdFor(uri.path);
    if (raw.charCodeAt(0) === 0xfeff) {
      this.bom = true;
      raw = raw.slice(1);
    }
    this.eolValue = detectEol(raw);
    this.text = normaliseEol(raw);
    this.savedVersion = this.isUntitled ? undefined : this.version;
    this.savedText = this.isUntitled ? undefined : this.text;
  }

  get fileName(): string {
    return this.isUntitled ? this.uri.path : this.uri.fsPath;
  }

  get baseName(): string {
    return path.basename(this.fileName);
  }

  get isDirty(): boolean {
    if (this.savedVersion === this.version) {
      return false;
    }
    return this.savedVersion === undefined || this.savedText === undefined || this.savedText !== this.text;
  }

  get eol(): number {
    return this.eolValue === "\r\n" ? EndOfLine.CRLF : EndOfLine.LF;
  }

  get eolString(): Eol {
    return this.eolValue;
  }

  get lineCount(): number {
    return this.starts().length;
  }

  // The text as it is written to disk.
  fileText(): string {
    return (this.bom ? "﻿" : "") + this.getText();
  }

  // The whole text with "\n" breaks, which is what the editor shows.
  lfText(): string {
    return this.text;
  }

  private starts(): number[] {
    if (!this.lineStarts) {
      const starts = [0];
      for (let index = this.text.indexOf("\n"); index >= 0; index = this.text.indexOf("\n", index + 1)) {
        starts.push(index + 1);
      }
      this.lineStarts = starts;
    }
    return this.lineStarts;
  }

  private lineEnd(line: number): number {
    const starts = this.starts();
    return line + 1 < starts.length ? starts[line + 1] - 1 : this.text.length;
  }

  private lineLength(line: number): number {
    return this.lineEnd(line) - this.starts()[line];
  }

  // Offsets in the API count each line break as eol.length characters.
  private apiStart(line: number): number {
    return this.starts()[line] + line * (this.eolValue.length - 1);
  }

  validatePosition(position: Position): Position {
    const lastLine = this.lineCount - 1;
    if (position.line < 0) {
      return new Position(0, 0);
    }
    if (position.line > lastLine) {
      return new Position(lastLine, this.lineLength(lastLine));
    }
    const character = Math.min(Math.max(position.character, 0), this.lineLength(position.line));
    return character === position.character ? position : new Position(position.line, character);
  }

  validateRange(range: Range): Range {
    const start = this.validatePosition(range.start);
    const end = this.validatePosition(range.end);
    return start === range.start && end === range.end ? range : new Range(start, end);
  }

  offsetAt(position: Position): number {
    const valid = this.validatePosition(position);
    return this.apiStart(valid.line) + valid.character;
  }

  positionAt(offset: number): Position {
    const total = this.text.length + (this.lineCount - 1) * (this.eolValue.length - 1);
    const target = Math.min(Math.max(Math.floor(offset), 0), total);
    let low = 0;
    let high = this.lineCount - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.apiStart(middle) <= target) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    // An offset between the \r and the \n of a break is the end of its line.
    return new Position(low, Math.min(target - this.apiStart(low), this.lineLength(low)));
  }

  private internalOffset(position: Position): number {
    const valid = this.validatePosition(position);
    return this.starts()[valid.line] + valid.character;
  }

  getText(range?: Range): string {
    const lf = range ? this.text.slice(this.internalOffset(range.start), this.internalOffset(range.end)) : this.text;
    return this.eolValue === "\r\n" ? lf.replace(/\n/g, "\r\n") : lf;
  }

  lineAt(lineOrPosition: number | Position): TextLine {
    const line = typeof lineOrPosition === "number" ? lineOrPosition : lineOrPosition.line;
    if (!Number.isInteger(line) || line < 0 || line >= this.lineCount) {
      throw new Error("Illegal value for `line`");
    }
    const start = this.starts()[line];
    const text = this.text.slice(start, this.lineEnd(line));
    const range = new Range(line, 0, line, text.length);
    const hasBreak = line + 1 < this.lineCount;
    const first = text.search(/\S/);
    return {
      lineNumber: line,
      text,
      range,
      rangeIncludingLineBreak: hasBreak ? new Range(line, 0, line + 1, 0) : range,
      firstNonWhitespaceCharacterIndex: first < 0 ? text.length : first,
      isEmptyOrWhitespace: first < 0
    };
  }

  getWordRangeAtPosition(position: Position, regex?: RegExp): Range | undefined {
    const valid = this.validatePosition(position);
    const text = this.lineAt(valid.line).text;
    const pattern = new RegExp((regex ?? DEFAULT_WORD).source, (regex ?? DEFAULT_WORD).flags.includes("g") ? (regex ?? DEFAULT_WORD).flags : `${(regex ?? DEFAULT_WORD).flags}g`);
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      if (match[0].length === 0) {
        pattern.lastIndex++;
        continue;
      }
      if (match.index <= valid.character && valid.character <= match.index + match[0].length) {
        return new Range(valid.line, match.index, valid.line, match.index + match[0].length);
      }
      if (match.index > valid.character) {
        break;
      }
    }
    return undefined;
  }

  save(): Promise<boolean> {
    return this.saveHandler ? this.saveHandler(this) : Promise.resolve(false);
  }

  toJSON(): unknown {
    return { uri: this.uri, fileName: this.fileName, languageId: this.languageId, version: this.version, isDirty: this.isDirty, isUntitled: this.isUntitled, lineCount: this.lineCount };
  }

  // Applies edits given against the document as it is now (what the editor reports; they must not overlap), and
  // returns the changes the way VS Code reports them: last edit first, each range valid when the ones before it
  // in the list have been applied. The version goes up by one, whatever the number of edits.
  applyEdits(edits: readonly RawEdit[]): ContentChange[] {
    const prepared = edits
      .map((edit) => ({ range: new Range(edit.from.line, edit.from.character, edit.to.line, edit.to.character), text: normaliseEol(edit.text) }))
      .map((edit) => ({ ...edit, range: this.validateRange(edit.range) }))
      .sort((a, b) => this.offsetAt(b.range.start) - this.offsetAt(a.range.start));
    const changes: ContentChange[] = [];
    for (const edit of prepared) {
      const rangeOffset = this.offsetAt(edit.range.start);
      const rangeLength = this.offsetAt(edit.range.end) - rangeOffset;
      const start = this.internalOffset(edit.range.start);
      const end = this.internalOffset(edit.range.end);
      this.text = this.text.slice(0, start) + edit.text + this.text.slice(end);
      this.lineStarts = undefined;
      changes.push({ range: edit.range, rangeOffset, rangeLength, text: this.eolValue === "\r\n" ? edit.text.replace(/\n/g, "\r\n") : edit.text });
    }
    if (changes.length > 0) {
      this.version += 1;
    }
    return changes;
  }

  // Replaces everything (a reload from disk). Returns the one change that describes it.
  replaceAll(raw: string): ContentChange | undefined {
    if (raw.charCodeAt(0) === 0xfeff) {
      this.bom = true;
      raw = raw.slice(1);
    } else {
      this.bom = false;
    }
    const eol = detectEol(raw);
    const next = normaliseEol(raw);
    if (next === this.text && eol === this.eolValue) {
      return undefined;
    }
    const whole = new Range(0, 0, this.lineCount - 1, this.lineLength(this.lineCount - 1));
    const change: ContentChange = { range: whole, rangeOffset: 0, rangeLength: this.offsetAt(whole.end), text: eol === "\r\n" ? next.replace(/\n/g, "\r\n") : next };
    this.text = next;
    this.eolValue = eol;
    this.lineStarts = undefined;
    this.version += 1;
    return change;
  }
}
