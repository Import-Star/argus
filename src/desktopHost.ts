import type { DaemonLaunch } from "./chat/types";

// What the Argus Desktop app tells the core about itself. The desktop extension host sets it on globalThis under
// DESKTOP_HOST_KEY before activating the extension; in VS Code nothing sets it, so getDesktopHost() is undefined.
// This is the only place the core knows the desktop app exists, and it must not import anything from desktop/.
export interface DesktopHost {
  // How to start the chat daemon (default: this process's own executable).
  daemonLaunch?: DaemonLaunch;
  // Asks for a folder when a new chat starts with no folder open.
  pickFolder?(): Promise<string | undefined>;
  // Marker id and label for ~/.claude/argus/hosts (the uninstall check).
  hostId: string;
  hostLabel: string;
}

export const DESKTOP_HOST_KEY = Symbol.for("argus.desktopHost");

export function getDesktopHost(): DesktopHost | undefined {
  return (globalThis as Record<symbol, unknown>)[DESKTOP_HOST_KEY] as DesktopHost | undefined;
}
