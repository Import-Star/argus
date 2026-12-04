// Filtering of quick pick items as the user types. Works on the wire items (no VS Code types), keeps the order and
// returns the handles to show.
import { stripCodicons } from "./codicon.ts";

export interface FilterItem {
  handle: number;
  separator?: boolean;
  label: string;
  description?: string;
  detail?: string;
  alwaysShow?: boolean;
}

export interface FilterOptions {
  matchOnDescription?: boolean;
  matchOnDetail?: boolean;
}

// Every character of `term` appears in order in `text`.
function subsequence(term: string, text: string): boolean {
  let at = 0;
  for (const char of term) {
    at = text.indexOf(char, at);
    if (at < 0) {
      return false;
    }
    at++;
  }
  return true;
}

export function itemMatches(item: FilterItem, value: string, options: FilterOptions = {}): boolean {
  const terms = value.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0 || item.alwaysShow) {
    return true;
  }
  const label = stripCodicons(item.label).toLowerCase();
  const extra = [options.matchOnDescription ? item.description : undefined, options.matchOnDetail ? item.detail : undefined].filter(Boolean).join(" ").toLowerCase();
  const haystack = `${label} ${extra}`;
  // A word of the query matches as a substring, or (typing "nc" for "New Chat") as letters in order in the label.
  return terms.every((term) => haystack.includes(term) || subsequence(term, label));
}

// A separator stays only while something under it is still shown.
export function filterHandles(items: readonly FilterItem[], value: string, options: FilterOptions = {}): number[] {
  const shown: number[] = [];
  let pendingSeparator: number | undefined;
  for (const item of items) {
    if (item.separator) {
      pendingSeparator = item.handle;
    } else if (itemMatches(item, value, options)) {
      if (pendingSeparator !== undefined) {
        shown.push(pendingSeparator);
        pendingSeparator = undefined;
      }
      shown.push(item.handle);
    }
  }
  return shown;
}
