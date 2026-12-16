// Registers argus-shell:// (the window page) and argus-webview://<panel-id>/ (each webview panel) with Electron.
import { protocol } from "electron";
import type { Session } from "electron";
import { serveShellRequest, serveWebviewRequest } from "./webviewProtocol.ts";
import type { PanelEntry, ServedResponse } from "./webviewProtocol.ts";
import type { ThemeKind } from "../shared/theme.ts";

// Must run before the app is ready.
export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: "argus-shell", privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: "argus-webview", privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ]);
}

const toResponse = (served: ServedResponse) =>
  new Response(served.body as unknown as ConstructorParameters<typeof Response>[0], { status: served.status, headers: { "content-type": served.contentType, "cache-control": "no-store" } });

export function registerProtocols(target: Session, deps: { shellDir: string; panel(id: string): PanelEntry | undefined; theme(): ThemeKind }): void {
  target.protocol.handle("argus-shell", (request) => toResponse(serveShellRequest(request.url, deps.shellDir)));
  target.protocol.handle("argus-webview", (request) => toResponse(serveWebviewRequest(request.url, { panel: deps.panel, theme: deps.theme })));
}
