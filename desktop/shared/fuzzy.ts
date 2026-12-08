// Fuzzy matching for Go to File (Ctrl/Cmd+P), VS Code style: the letters of the query must appear in order in the
// text; the best placement is the one with the most letters in a row and the most at the start of a word (after a
// separator, or a lower to upper case change), and the matches are the ranges to highlight. Pure functions, used by
// the window page.

export type Range = [start: number, end: number];

export interface FuzzyMatch {
  score: number;
  // Half-open ranges of the matched letters, merged where they touch.
  ranges: Range[];
}

const SEPARATORS = new Set(["/", "\\", ".", "_", "-", " ", ":"]);

const isUpper = (char: string) => char !== char.toLowerCase();

function boundaryBonus(text: string, at: number): number {
  if (at === 0) {
    return 8;
  }
  const before = text[at - 1];
  if (SEPARATORS.has(before)) {
    return 6;
  }
  if (isUpper(text[at]) && !isUpper(before)) {
    return 5;
  }
  return 0;
}

// Every letter of `needle` (already lower case) appears in order in `haystack` (lower case). Cheap: run first.
export function isSubsequence(needle: string, haystack: string): boolean {
  let at = 0;
  for (let i = 0; i < needle.length; i++) {
    at = haystack.indexOf(needle[i], at);
    if (at < 0) {
      return false;
    }
    at++;
  }
  return true;
}

function toRanges(positions: number[]): Range[] {
  const ranges: Range[] = [];
  for (const at of positions) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === at) {
      last[1] = at + 1;
    } else {
      ranges.push([at, at + 1]);
    }
  }
  return ranges;
}

let scoreBlock = new Float64Array(4096);
let fromBlock = new Int32Array(4096);
const CONSECUTIVE = 6;
const GAP = -1.5;

// The best match of `query` in `text`, or undefined. Case-insensitive; whitespace in the query is ignored.
export function fuzzyMatch(query: string, text: string): FuzzyMatch | undefined {
  const needle = query.replace(/\s+/g, "").toLowerCase();
  if (!needle) {
    return { score: 0, ranges: [] };
  }
  const lower = text.toLowerCase();
  // toLowerCase can change the length of an odd character; matching by index would then be wrong.
  if (lower.length !== text.length || needle.length > text.length || !isSubsequence(needle, lower)) {
    return undefined;
  }
  const n = text.length;
  const m = needle.length;
  const NONE = Number.NEGATIVE_INFINITY;
  // best[i][j]: the best score with needle[i] matched at text[j]; from[i][j]: where needle[i-1] was in that placement.
  // The tables are one reused block (a query is matched against tens of thousands of paths), not new arrays per call.
  if (scoreBlock.length < m * n) {
    scoreBlock = new Float64Array(m * n);
    fromBlock = new Int32Array(m * n);
  }
  const best: Float64Array[] = [];
  const from: Int32Array[] = [];
  for (let i = 0; i < m; i++) {
    const row = scoreBlock.subarray(i * n, (i + 1) * n).fill(NONE);
    const back = fromBlock.subarray(i * n, (i + 1) * n).fill(-1);
    let running = NONE;
    let runningAt = -1;
    for (let j = 0; j < n; j++) {
      // The best earlier placement of the previous letter that ends before j - 1 (a gap), kept as a running maximum.
      if (i > 0 && j >= 2) {
        const candidate = best[i - 1][j - 2];
        if (candidate > running) {
          running = candidate;
          runningAt = j - 2;
        }
      }
      if (lower[j] !== needle[i]) {
        continue;
      }
      const own = 1 + boundaryBonus(text, j);
      if (i === 0) {
        row[j] = own;
        continue;
      }
      let value = NONE;
      let source = -1;
      if (j >= 1 && best[i - 1][j - 1] > NONE) {
        value = best[i - 1][j - 1] + CONSECUTIVE;
        source = j - 1;
      }
      if (running > NONE && running + GAP > value) {
        value = running + GAP;
        source = runningAt;
      }
      if (source >= 0) {
        row[j] = value + own;
        back[j] = source;
      }
    }
    best.push(row);
    from.push(back);
  }
  let end = -1;
  let score = NONE;
  for (let j = 0; j < n; j++) {
    if (best[m - 1][j] > score) {
      score = best[m - 1][j];
      end = j;
    }
  }
  if (end < 0) {
    return undefined;
  }
  const positions: number[] = [];
  for (let i = m - 1, j = end; i >= 0; i--) {
    positions.unshift(j);
    j = from[i][j];
  }
  return { score, ranges: toRanges(positions) };
}

// ---- files ----------------------------------------------------------------------------------------------------

export interface FileEntry {
  // Index of the workspace folder, and the path under it with "/" separators.
  folder: number;
  path: string;
}

export interface FileHit {
  entry: FileEntry;
  score: number;
  // Highlights in the file name and in the folder part of the path ("src/shell" of "src/shell/main.tsx").
  nameRanges: Range[];
  dirRanges: Range[];
}

export const baseOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
export const dirOf = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");

// How a name relates to the query, best first; the score of the hit is mostly this tier.
const TIER = { exact: 5e4, prefix: 4e4, contiguous: 3e4, name: 2e4, path: 1e4 };

// Ranks one file for a query, or undefined when it does not match. A query with "/" is matched against the whole path.
export function matchFile(query: string, entry: FileEntry, recentBonus = 0): FileHit | undefined {
  const needle = query.replace(/\s+/g, "");
  const name = baseOf(entry.path);
  const dir = dirOf(entry.path);
  if (!needle) {
    return { entry, score: recentBonus, nameRanges: [], dirRanges: [] };
  }
  const lowerNeedle = needle.toLowerCase();
  // Every way of matching needs the letters in order somewhere in the path: most files stop here, cheaply.
  if (!isSubsequence(lowerNeedle.replace(/\\/g, "/"), entry.path.toLowerCase())) {
    return undefined;
  }
  const lowerName = name.toLowerCase();
  const nameMatch = needle.includes("/") ? undefined : fuzzyMatch(needle, name);
  if (nameMatch) {
    let tier = TIER.name;
    if (lowerName === lowerNeedle) {
      tier = TIER.exact;
    } else if (lowerName.startsWith(lowerNeedle)) {
      tier = TIER.prefix;
    } else if (lowerName.includes(lowerNeedle)) {
      tier = TIER.contiguous;
    }
    // Prefer a short name among equals.
    return { entry, score: tier + nameMatch.score * 10 - name.length + recentBonus, nameRanges: nameMatch.ranges, dirRanges: [] };
  }
  const full = fuzzyMatch(needle.replace(/\\/g, "/"), entry.path);
  if (!full) {
    return undefined;
  }
  const split = dir.length + 1;
  const nameRanges: Range[] = [];
  const dirRanges: Range[] = [];
  for (const [start, end] of full.ranges) {
    if (start < split) {
      dirRanges.push([start, Math.min(end, dir.length)]);
    }
    if (end > split) {
      nameRanges.push([Math.max(start, split) - split, end - split]);
    }
  }
  return { entry, score: TIER.path + full.score * 10 - entry.path.length + recentBonus, nameRanges: nameRanges.filter(([a, b]) => b > a), dirRanges: dirRanges.filter(([a, b]) => b > a) };
}

const collator = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// The best `limit` hits, best first. `recent` maps a file to its rank among the recently opened (0 is the latest): those
// win ties and get a small bonus. Equal scores: shorter path, then alphabetical.
export function rankFiles(query: string, entries: readonly FileEntry[], options: { limit: number; recent?: (entry: FileEntry) => number | undefined; matched?: (entries: FileEntry[]) => void }): FileHit[] {
  const hits: FileHit[] = [];
  for (const entry of entries) {
    const rank = options.recent?.(entry);
    const hit = matchFile(query, entry, rank === undefined ? 0 : 500 - Math.min(rank, 400));
    if (hit) {
      hits.push(hit);
    }
  }
  // Every file that matched (not just the best): a longer query only needs to look at these.
  options.matched?.(hits.map((hit) => hit.entry));
  hits.sort((a, b) => b.score - a.score || a.entry.path.length - b.entry.path.length || collator(a.entry.path, b.entry.path) || a.entry.folder - b.entry.folder);
  return hits.slice(0, options.limit);
}

// ---- "file:line" ------------------------------------------------------------------------------------------------

export interface FileQuery {
  query: string;
  // 1-based, as typed.
  line?: number;
  column?: number;
}

// "foo.ts:42", "foo.ts:42:7", "foo.ts#42", "foo.ts(42)" and "foo.ts(42,7)" mean line 42 (column 7) of what "foo.ts" matches.
export function parseFileQuery(value: string): FileQuery {
  const text = value.trim();
  const match = /^(.*?)(?:[:#](\d+)(?:[:,](\d+))?|\((\d+)(?:,\s*(\d+))?\))\s*$/.exec(text);
  if (!match || !match[1].trim()) {
    return { query: text };
  }
  const line = Number(match[2] ?? match[4]);
  const column = match[3] ?? match[5];
  if (!(line >= 1)) {
    return { query: text };
  }
  return { query: match[1].trim(), line, column: column ? Math.max(1, Number(column)) : undefined };
}
