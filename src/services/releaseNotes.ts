export interface ReleaseItem {
  text: string;
  image?: { alt: string; path: string };
}

export interface Release {
  version: string;
  highlights: ReleaseItem[];
  changes: ReleaseItem[];
}

// Reads CHANGELOG.md into releases, newest first. Items under a release's "### Highlights" heading are highlights;
// every other item is a change. An item's indented lines are joined onto it, except a highlight's indented
// `![alt](media/whats-new/...)` line, which is its picture.
export function parseChangelog(markdown: string): Release[] {
  const releases: Release[] = [];
  let release: Release | undefined;
  let highlights = false;
  let item: ReleaseItem | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      const version = /^## (\d+\.\d+\.\d+)\s*$/.exec(line)?.[1];
      release = version ? { version, highlights: [], changes: [] } : undefined;
      if (release) {
        releases.push(release);
      }
      highlights = false;
      item = undefined;
    } else if (release && line.startsWith("### ")) {
      highlights = /^### highlights\s*$/i.test(line);
      item = undefined;
    } else if (release && line.startsWith("- ")) {
      item = { text: line.slice(2).trim() };
      (highlights ? release.highlights : release.changes).push(item);
    } else if (release && item && /^\s+\S/.test(line)) {
      // `vsce package` rewrites relative links in the bundled CHANGELOG.md to https://github.com/<repo>/raw/<ref>/...,
      // so accept that form too and use the copy of the file inside the extension.
      const image = highlights ? /^\s+!\[([^\]]*)\]\((?:https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/raw\/[\w.-]+\/)?(media\/whats-new\/[\w.-]+)\)\s*$/.exec(line) : null;
      if (image) {
        item.image = { alt: image[1], path: image[2] };
      } else {
        item.text += ` ${line.trim()}`;
      }
    }
  }
  return releases;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);
}

// Renders the inline Markdown the changelog uses: `code`, **bold** and [links](https://...).
export function inlineMarkdown(text: string): string {
  const code: string[] = [];
  return escapeHtml(text.replace(/`([^`]+)`/g, (_, inner: string) => `\u0000${code.push(inner) - 1}\u0000`))
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="#" data-url="$2">$1</a>')
    .replace(/\u0000(\d+)\u0000/g, (_, index: string) => `<code>${escapeHtml(code[Number(index)])}</code>`);
}

// The version to show notes for after an update, or undefined. A first install stores the version without showing.
export function versionToAnnounce(current: string, lastSeen: string | undefined, installedBefore: boolean): string | undefined {
  return lastSeen ? (lastSeen !== current ? current : undefined) : installedBefore ? current : undefined;
}

// Whether version `a` is newer than `b`, comparing X.Y.Z numerically.
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) {
      return (x[i] ?? 0) > (y[i] ?? 0);
    }
  }
  return false;
}

// The notes to show for `version`, with the rest of its minor version folded in so 0.16.1 still shows 0.16.0's
// highlights. After an update from `since` across minor versions, `missed` lists every release newer than `since`
// one by one, newest first, so a jump from 0.19.0 to 0.22.0 also shows 0.21, 0.20 and 0.19.x; it is empty when the
// update stayed within one minor version. `earlier` is the rest.
export function notesFor(releases: Release[], version: string, since?: string): { current?: Release; missed: Release[]; earlier: Release[] } {
  const index = Math.max(0, releases.findIndex((release) => release.version === version));
  const minor = (release: Release) => release.version.split(".").slice(0, 2).join(".");
  let end = index + 1;
  while (releases[end] && minor(releases[end]) === minor(releases[index])) {
    end++;
  }
  const line = dropRepeats(releases.slice(index, end));
  const current = line.length ? { version: line[0].version, highlights: line.flatMap((release) => release.highlights), changes: line.flatMap((release) => release.changes) } : undefined;
  const rest = releases.slice(end);
  const missed = since ? rest.filter((release) => isNewer(release.version, since)) : [];
  // With missed releases, each release since `since` is listed under its own version, current minor line included.
  return { current, missed: missed.length ? dropRepeats([...line, ...missed]) : [], earlier: rest.filter((release) => !missed.includes(release)) };
}

// A patch release can repeat its minor version's notes (0.29.1 repeats 0.29.0), so when releases are shown together,
// a highlight or change already shown in a newer one is left out of the older one.
function dropRepeats(releases: Release[]): Release[] {
  const seen = new Set<string>();
  const fresh = (items: ReleaseItem[]) => items.filter((item) => !seen.has(item.text) && seen.add(item.text));
  return releases.map((release) => ({ ...release, highlights: fresh(release.highlights), changes: fresh(release.changes) }));
}
