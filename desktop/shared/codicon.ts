// "$(sync~spin) text" in labels: split into icon and text segments. "\$(" escapes.
export type TextSegment = { kind: "text"; text: string } | { kind: "icon"; id: string; modifier?: string };

const ICON = /\\\$\(|\$\(([a-z0-9-]+)(?:~([a-z]+))?\)/gi;

export function parseCodicons(text: string): TextSegment[] {
  const out: TextSegment[] = [];
  let last = 0;
  let buffer = "";
  for (const match of text.matchAll(ICON)) {
    buffer += text.slice(last, match.index);
    last = match.index + match[0].length;
    if (match[0].startsWith("\\")) {
      buffer += "$(";
      continue;
    }
    if (buffer) {
      out.push({ kind: "text", text: buffer });
      buffer = "";
    }
    out.push({ kind: "icon", id: match[1], modifier: match[2] });
  }
  buffer += text.slice(last);
  if (buffer) {
    out.push({ kind: "text", text: buffer });
  }
  return out;
}

// The words only, for matching and sorting.
export function stripCodicons(text: string): string {
  return parseCodicons(text)
    .map((segment) => (segment.kind === "text" ? segment.text : ""))
    .join("")
    .trim();
}
