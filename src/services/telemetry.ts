import * as vscode from "vscode";
import { dailyActiveDue, PostHogClient, telemetryConfig, TelemetryProperties, versionEvent } from "./telemetryClient";

const LAST_VERSION_KEY = "argus.telemetry.lastVersion";
const LAST_ACTIVE_KEY = "argus.telemetry.lastActiveDay";
// A window left open past midnight still counts as active the next day.
const ACTIVE_CHECK_MS = 60 * 60_000;

let client: PostHogClient | undefined;

/** True when this build has a PostHog key, VS Code's telemetry setting allows it and `argus.telemetry.enabled` is on. */
function enabled(): boolean {
  return Boolean(client) && vscode.env.isTelemetryEnabled && vscode.workspace.getConfiguration("argus").get<boolean>("telemetry.enabled", true);
}

/** Records one usage event. Does nothing when telemetry is off. */
export function track(event: string, properties?: TelemetryProperties): void {
  if (enabled()) {
    client?.capture(event, properties);
  }
}

/** vscode.commands.registerCommand that also counts each run of the command. Only the command's name is sent. */
export function registerCommand(command: string, handler: (...args: any[]) => unknown): vscode.Disposable {
  return vscode.commands.registerCommand(command, (...args: unknown[]) => {
    track("command_run", { command });
    return handler(...args);
  });
}

/** Sends what is queued, e.g. when the extension stops. */
export function flushTelemetry(): Promise<void> {
  return client?.flush() ?? Promise.resolve();
}

// `previousVersion`: the version What's New saw last, for machines that ran Argus before it had telemetry.
export function startTelemetry(context: vscode.ExtensionContext, previousVersion: string | undefined): void {
  const config = telemetryConfig(context.extension.packageJSON);
  if (!config) {
    return;
  }
  const version = String(context.extension.packageJSON.version);
  client = new PostHogClient(config, vscode.env.machineId, {
    argus_version: version,
    editor: vscode.env.appName,
    editor_version: vscode.version,
    platform: process.platform,
    arch: process.arch,
    remote: vscode.env.remoteName ?? "local",
    ui_kind: vscode.env.uiKind === vscode.UIKind.Web ? "web" : "desktop"
  });

  // Recorded even while telemetry is off, so turning it on later doesn't report an old update as new.
  const lastVersion = context.globalState.get<string>(LAST_VERSION_KEY) ?? previousVersion;
  const change = versionEvent(lastVersion, version);
  void context.globalState.update(LAST_VERSION_KEY, version);
  if (change) {
    track(change.event, change.properties);
  }

  const sendActive = () => {
    const today = dailyActiveDue(context.globalState.get<string>(LAST_ACTIVE_KEY), new Date());
    if (today && enabled()) {
      void context.globalState.update(LAST_ACTIVE_KEY, today);
      track("extension_active", { projects_enabled: vscode.workspace.getConfiguration("argus").get<boolean>("projects.enabled", false) });
    }
  };
  sendActive();
  const timer = setInterval(sendActive, ACTIVE_CHECK_MS);

  const dropIfOff = () => {
    if (!enabled()) {
      client?.clear();
    }
  };
  context.subscriptions.push(
    vscode.env.onDidChangeTelemetryEnabled(dropIfOff),
    vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("argus.telemetry.enabled") && dropIfOff()),
    { dispose: () => clearInterval(timer) }
  );
}
