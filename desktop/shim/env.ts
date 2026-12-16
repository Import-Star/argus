import { randomUUID } from "node:crypto";
import type { Runtime } from "./runtime.ts";
import { EventEmitter } from "./types.ts";
import type { UriType } from "./types.ts";

export function createEnv(runtime: Runtime, init: { extensionRoot: string }) {
  const shellEmitter = new EventEmitter<string>();
  const telemetryEmitter = new EventEmitter<boolean>();
  const sessionId = randomUUID();
  return {
    env: {
      appName: "Argus Desktop",
      appRoot: init.extensionRoot,
      appHost: "desktop",
      uriScheme: "argus",
      language: "en",
      machineId: "argus-desktop",
      sessionId,
      isNewAppInstall: false,
      // Telemetry stays off in Argus Desktop, so the setting never changes.
      isTelemetryEnabled: false,
      onDidChangeTelemetryEnabled: telemetryEmitter.event,
      // UIKind.Desktop
      uiKind: 1,
      remoteName: undefined,
      shell: process.env.SHELL ?? process.env.ComSpec ?? "",
      onDidChangeShell: shellEmitter.event,
      clipboard: {
        readText: () => runtime.call<string>("clipboard.read", undefined, { ui: true }),
        writeText: async (text: string) => {
          await runtime.call("clipboard.write", { text });
        }
      },
      async openExternal(target: UriType) {
        return runtime.call<boolean>("shell.openExternal", { url: target.toString() });
      },
      asExternalUri: async (uri: UriType) => uri
    },
    dispose: () => {
      shellEmitter.dispose();
      telemetryEmitter.dispose();
    }
  };
}
