// argus:// links (the OS hands them to the app): the rewrite the extension's URI handler needs, finding links in a
// command line, and choosing the window a link goes to. Pure, so it is unit-tested without Electron.
import path from "node:path";

export const ARGUS_SCHEME = "argus";

const LINK = /^argus:\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i;

// `argus://new-agent?cwd=x` parses with authority "new-agent" and an empty path, but the extension checks
// `uri.path === "/new-agent"`. Move the authority into the path: `argus:///new-agent?cwd=x`. A trailing slash
// (Windows adds one) is dropped. Anything that is not an argus:// link gives undefined.
export function rewriteArgusUri(raw: string): string | undefined {
  const match = LINK.exec(raw.trim());
  if (!match) {
    return undefined;
  }
  const [, authority, rest, query = "", fragment = ""] = match;
  const joined = `/${authority}${rest}`.replace(/\/{2,}/g, "/");
  const pathPart = joined.length > 1 ? joined.replace(/\/+$/, "") : joined;
  if (pathPart === "/") {
    return undefined;
  }
  return `${ARGUS_SCHEME}://${pathPart}${query}${fragment}`;
}

// The argus:// links in a command line (Windows and Linux pass them as arguments), rewritten.
export function argusLinksIn(argv: readonly string[]): string[] {
  const links: string[] = [];
  for (const arg of argv) {
    const rewritten = /^argus:\/\//i.test(arg) ? rewriteArgusUri(arg) : undefined;
    if (rewritten) {
      links.push(rewritten);
    }
  }
  return links;
}

// The folder a link is about: its `cwd` or `folder` query parameter.
export function linkFolder(link: string): string | undefined {
  const query = /\?([^#]*)/.exec(link)?.[1];
  if (!query) {
    return undefined;
  }
  const params = new URLSearchParams(query);
  return params.get("cwd") ?? params.get("folder") ?? undefined;
}

// Same folder, compared the way the file system would (case-insensitive on Windows and macOS).
export function folderKey(folder: string, platform: string = process.platform): string {
  const resolved = path.resolve(folder).replace(/[\\/]+$/, "");
  return platform === "win32" || platform === "darwin" ? resolved.toLowerCase() : resolved;
}

export interface WindowRef {
  id: string;
  folder?: string;
  focused: boolean;
}

// The window whose folder is the link's folder (or contains it; the deepest wins), else the focused window, else the
// first. Undefined only when there are no windows.
export function routeLink(link: string, windows: readonly WindowRef[], platform: string = process.platform): string | undefined {
  const target = linkFolder(link);
  if (target) {
    const wanted = folderKey(target, platform);
    let best: { id: string; length: number } | undefined;
    for (const window of windows) {
      if (!window.folder) {
        continue;
      }
      const own = folderKey(window.folder, platform);
      const inside = wanted === own || wanted.startsWith(own + (platform === "win32" ? "\\" : "/")) || wanted.startsWith(own + "/");
      if (inside && (!best || own.length > best.length)) {
        best = { id: window.id, length: own.length };
      }
    }
    if (best) {
      return best.id;
    }
  }
  return windows.find((window) => window.focused)?.id ?? windows[0]?.id;
}
