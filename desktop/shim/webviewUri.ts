// How webview resources map to URLs. A panel's page lives at argus-webview://<panel-id>/ and a file under one of
// its localResourceRoots at argus-webview://<panel-id>/file/<uri path>, so every panel has its own origin.
import path from "node:path";
import { Uri } from "./types.ts";

export const WEBVIEW_SCHEME = "argus-webview";

export function panelOrigin(panelId: string): string {
  return `${WEBVIEW_SCHEME}://${panelId}`;
}

export function toWebviewUri(panelId: string, resource: { scheme?: string; path: string; query?: string; fragment?: string }): ReturnType<typeof Uri.from> {
  return Uri.from({ scheme: WEBVIEW_SCHEME, authority: panelId, path: `/file${resource.path}`, query: resource.query ?? "", fragment: resource.fragment ?? "" });
}

// The file a /file/... request path stands for, or undefined when it isn't one. `urlPath` is the URL's path,
// still percent-encoded.
export function fileForWebviewPath(urlPath: string): string | undefined {
  if (!urlPath.startsWith("/file/")) {
    return undefined;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath.slice("/file".length));
  } catch {
    return undefined;
  }
  if (decoded.includes("\0")) {
    return undefined;
  }
  // "/c:/Users/x" on Windows is "C:\Users\x".
  return Uri.from({ scheme: "file", path: decoded }).fsPath;
}

// True when `file` is one of `roots` or inside one. Both are resolved first, so ".." can't climb out; compared
// case-insensitively on Windows and macOS, whose file systems are.
export function isInsideRoots(file: string, roots: readonly string[], platform: NodeJS.Platform = process.platform): boolean {
  const flavour = platform === "win32" ? path.win32 : path.posix;
  const fold = (value: string) => (platform === "win32" || platform === "darwin" ? value.toLowerCase() : value);
  const target = fold(flavour.resolve(file));
  return roots.some((root) => {
    const base = fold(flavour.resolve(root));
    const relative = flavour.relative(base, target);
    return relative === "" || (!relative.startsWith("..") && !flavour.isAbsolute(relative));
  });
}
