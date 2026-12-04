// Decisions of the auto-updater that need no Electron, so they can be unit-tested.
import { compareVersions } from "../../../src/chat/buildOrder.ts";
import { osIntegrationAllowed } from "../osIntegration.ts";

export const UPDATE_SETTING = "argus.desktop.updates.auto";
// Where a test run points the updater (a generic-provider server). Honoured only by a run that is not packaged.
export const UPDATE_URL_ENV = "ARGUS_DESKTOP_UPDATE_URL";
// A test run records quitAndInstall instead of running it. Honoured only by a run that is not packaged.
export const UPDATE_DRY_INSTALL_ENV = "ARGUS_DESKTOP_UPDATE_DRY_INSTALL";
export const RELEASES_URL = "https://github.com/Import-Star/argus/releases";

export function releasePageUrl(version: string): string {
  return `${RELEASES_URL}/tag/v${version.replace(/^v/, "")}`;
}

// The test override: an unpackaged run with ARGUS_DESKTOP_UPDATE_URL set (never an installed app, so a stray variable
// cannot send a real install to another server).
export function feedOverride(isPackaged: boolean, env: Record<string, string | undefined> = process.env): string | undefined {
  return !isPackaged && env[UPDATE_URL_ENV] ? env[UPDATE_URL_ENV] : undefined;
}

export function dryInstall(isPackaged: boolean, env: Record<string, string | undefined> = process.env): boolean {
  return !isPackaged && env[UPDATE_DRY_INSTALL_ENV] === "1";
}

// May this run look for updates at all? An installed app without ARGUS_DESKTOP_NO_OS_INTEGRATION=1, or a test run
// that has a feed override (which has no integration to switch off, so NO_OS_INTEGRATION does not stop it).
export function updatesAllowed(isPackaged: boolean, env: Record<string, string | undefined> = process.env): boolean {
  return feedOverride(isPackaged, env) !== undefined || osIntegrationAllowed(isPackaged, env);
}

export function isNewerVersion(candidate: string | undefined, current: string): boolean {
  const order = compareVersions(candidate, current);
  return order !== undefined && order > 0;
}

// macOS only installs an update into an app that has a Developer ID signature, so an unsigned (or ad-hoc signed) Mac
// build shows a link to the release page instead of downloading and installing.
export function canSelfUpdate(platform: string, signed: boolean): boolean {
  return platform !== "darwin" || signed;
}

// `codesign -dvv <app>` prints to stderr; "Authority=Developer ID Application: ..." only appears for a real signature
// (an ad-hoc one says "Signature=adhoc", an unsigned app "code object is not signed at all").
export function isDeveloperIdSigned(codesignOutput: string): boolean {
  return /^Authority=Developer ID Application:/m.test(codesignOutput) && !/Signature=adhoc/.test(codesignOutput);
}

// What the daemon said about the chats.
export type DaemonStatus =
  | { running: false }
  // busy undefined: the daemon is older than the "busy" request, or did not answer.
  // open: how many live chats the daemon holds (from its hello answer); undefined if it did not say.
  | { running: true; busy: string[] | undefined; onApp: boolean; open?: number };

export type InstallPlan =
  | { kind: "install" }
  // Ask first. reason: chats are working / we could not tell. warnDaemon: the daemon runs on this app's own binary, so
  // installing stops it (and the chats it holds).
  | { kind: "ask"; reason: "busy" | "unknown" | "daemon"; busy: string[]; warnDaemon: boolean };

export function installPlan(status: DaemonStatus): InstallPlan {
  if (!status.running) {
    return { kind: "install" };
  }
  if (status.busy === undefined) {
    return { kind: "ask", reason: "unknown", busy: [], warnDaemon: status.onApp };
  }
  if (status.busy.length > 0) {
    return { kind: "ask", reason: "busy", busy: status.busy, warnDaemon: status.onApp };
  }
  // Idle chats, but the daemon runs on this app's own binary and still holds chats: installing stops it, so say so
  // first. With no chat open there is nothing to lose (the daemon may only be kept up by a connected window).
  if (status.onApp && status.open !== 0) {
    return { kind: "ask", reason: "daemon", busy: [], warnDaemon: true };
  }
  return { kind: "install" };
}

export function askText(plan: Extract<InstallPlan, { kind: "ask" }>): { message: string; detail: string } {
  const message = plan.reason === "busy" ? `${plan.busy.length === 1 ? "A chat is" : `${plan.busy.length} chats are`} still working.` : plan.reason === "daemon" ? "Chats are open in VS Code or Argus." : "Argus could not check whether chats are working.";
  const lines = plan.reason === "daemon" ? [] : [plan.reason === "busy" ? "Installing now ends the work they are doing." : "Installing now may end a chat that is working."];
  if (plan.warnDaemon) {
    lines.push("The chat background process is running from this app, so it will stop and restart with the new version.");
  }
  return { message, detail: lines.join(" ") };
}
