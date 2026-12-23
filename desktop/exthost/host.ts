// The extension host: runs the unchanged compiled extension (out/extension.js) on the vscode shim. Lives in an
// Electron utilityProcess (one per window) but only needs a Transport, so tests run it in plain node.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { Bridge } from "./bridge.ts";
import type { Transport } from "./bridge.ts";
import { buildContext } from "./context.ts";
import { desktopDaemonLaunch } from "./daemonLaunch.ts";
import { installVscodeHook } from "./moduleHook.ts";
import { installEventProbe } from "./probe.ts";
import { mergeDesktopPackage } from "../shared/desktopPackage.ts";
import { THEME_NAMES } from "../shared/themeCatalog.ts";
import { createShim } from "../shim/index.ts";
import type { Shim } from "../shim/index.ts";
import type { ShimInit } from "../shim/runtime.ts";

// Same key as src/desktopHost.ts (the core must not import desktop/, so the string is the contract).
export const DESKTOP_HOST_KEY = Symbol.for("argus.desktopHost");

export interface ExtensionHostOptions {
  transport: Transport;
  // Called with each diagnostic line (default: stderr).
  log?: (line: string) => void;
}

export interface ExtensionHost {
  bridge: Bridge;
  // Resolves once activate() has returned (rejects if it threw).
  activated: Promise<void>;
  shim: Shim | undefined;
  // deactivate(), dispose subscriptions, undo the global hooks.
  dispose(): Promise<void>;
}

// The main process starts the host by sending "init" (a ShimInit minus packageJSON, which is read here).
export function startExtensionHost(options: ExtensionHostOptions): ExtensionHost {
  const log = options.log ?? ((line: string) => process.stderr.write(`[argus exthost] ${line}\n`));
  const bridge = new Bridge(options.transport, log);
  let removeHook: (() => void) | undefined;
  let context: ReturnType<typeof buildContext> | undefined;
  let extensionModule: { deactivate?: () => unknown } | undefined;
  const host: ExtensionHost = {
    bridge,
    shim: undefined,
    activated: undefined as unknown as Promise<void>,
    async dispose() {
      try {
        // The layout first: deactivate and the subscriptions close every chat panel, and a layout saved after that
        // would be empty.
        await host.shim?.window.webviews.saveLayout().catch((error) => log(`saving the layout: ${error}`));
        await extensionModule?.deactivate?.();
        for (const subscription of [...(context?.subscriptions ?? [])].reverse()) {
          try {
            subscription.dispose();
          } catch (error) {
            log(`dispose: ${error}`);
          }
        }
      } finally {
        delete (globalThis as Record<symbol, unknown>)[DESKTOP_HOST_KEY];
        host.shim?.dispose();
        removeHook?.();
        bridge.close();
      }
    }
  };

  host.activated = new Promise<void>((resolve, reject) => {
    const subscription = bridge.on("init", (params: Omit<ShimInit, "packageJSON">) => {
      subscription.dispose();
      try {
        const base = JSON.parse(fs.readFileSync(path.join(params.extensionRoot, "package.json"), "utf8"));
        // Settings only the desktop app has (close to tray, ...) join the extension's, so the Settings tab lists them.
        let desktopPackage: unknown;
        try {
          desktopPackage = JSON.parse(fs.readFileSync(path.join(params.extensionRoot, "desktop", "package.desktop.json"), "utf8"));
        } catch {
          // not shipped with this build
        }
        const packageJSON = mergeDesktopPackage(base, desktopPackage as Parameters<typeof mergeDesktopPackage>[1], process.platform);
        const init: ShimInit = { ...params, packageJSON };
        // 1. The shim, and the hook that serves it, before anything of the extension is required.
        const shim = createShim(bridge, init);
        host.shim = shim;
        removeHook = installVscodeHook(shim.vscode);
        if (process.env.ARGUS_DESKTOP_EVENT_PROBE === "1") {
          installEventProbe(shim.vscode, log);
        }
        bridge.on("shell.ready", () => bridge.setShellReady());
        // 2. What the core may ask of the desktop app.
        context = buildContext(shim, init, shim.vscode);
        const desktopHost = {
          hostId: "desktop",
          hostLabel: "Argus Desktop",
          daemonLaunch: desktopDaemonLaunch(init.extensionRoot),
          pickFolder: () => bridge.call<string | undefined>("dialog.pickFolder", undefined, { ui: true })
        };
        (globalThis as Record<symbol, unknown>)[DESKTOP_HOST_KEY] = desktopHost;
        registerDesktopCommands(shim, bridge);
        // 3. The extension itself.
        const load = createRequire(path.join(init.extensionRoot, "package.json"));
        // Not packageJSON.main: in an installed app the package.json's main is the desktop entry (out/desktop/main.js,
        // set by electron-builder's extraMetadata), because Electron starts the app from it.
        extensionModule = load(path.join(init.extensionRoot, "out", "extension.js"));
        const activate = (extensionModule as unknown as { activate(context: unknown): unknown }).activate;
        Promise.resolve(activate(context)).then(
          (exports) => {
            context!.extension.exports = exports;
            bridge.notify("exthost.activated", { commands: shim.commands.registeredCommands() });
            resolve();
          },
          (error) => {
            bridge.notify("exthost.failed", { error: String(error?.stack ?? error) });
            reject(error);
          }
        );
      } catch (error) {
        bridge.notify("exthost.failed", { error: String((error as Error)?.stack ?? error) });
        reject(error);
      }
    });
  });
  // An unobserved rejection must not kill the process; the failure is reported over the bridge.
  host.activated.catch(() => {});
  bridge.handle("shutdown", () => host.dispose());
  bridge.handle("editors.dirty", () => host.shim?.window.editors.dirtyNames() ?? []);
  bridge.handle("editors.pauseWatchers", (params: { path: string }) => host.shim?.window.editors.pauseWatchers(String(params?.path ?? "")));
  bridge.handle("editors.resumeWatchers", () => host.shim?.window.editors.resumeWatchers());
  bridge.handle("editors.saveAll", () => host.shim?.window.editors.saveAll() ?? true);
  return host;
}

// Commands only the desktop app has (desktop/package.desktop.json).
function registerDesktopCommands(shim: Shim, bridge: Bridge): void {
  const vscode = shim.vscode as Record<string, any>;
  // Opening, closing and switching folders is the app's: main picks the folder and decides which window shows it.
  shim.commands.registerCommand("argus.desktop.openFolder", () => bridge.notify("folders.pick", {}));
  shim.commands.registerCommand("argus.desktop.closeFolder", () => bridge.notify("folders.close", {}));
  shim.commands.registerCommand("argus.desktop.revealFolder", () => bridge.notify("folders.reveal", {}));
  shim.commands.registerCommand("argus.desktop.openWorkspace", () => bridge.notify("folders.pickWorkspace", {}));
  shim.commands.registerCommand("argus.desktop.addFolder", () => bridge.notify("folders.add", {}));
  shim.commands.registerCommand("argus.desktop.saveWorkspaceAs", () => bridge.notify("folders.saveAs", {}));
  shim.commands.registerCommand("argus.desktop.removeFolder", () => bridge.notify("shell.action", { action: "argus.shell.removeFolder" }));
  shim.commands.registerCommand("argus.desktop.clearRecent", () => bridge.notify("folders.clearRecent", {}));
  // The window page shows these (the start screen, the folder menu).
  shim.commands.registerCommand("argus.desktop.showWelcome", () => bridge.notify("shell.action", { action: "argus.shell.showWelcome" }));
  shim.commands.registerCommand("argus.desktop.folderMenu", () => bridge.notify("shell.action", { action: "argus.shell.folderMenu" }));
  shim.commands.registerCommand("argus.desktop.openRecent", () => bridge.notify("shell.action", { action: "argus.shell.openRecent" }));
  shim.commands.registerCommand("argus.desktop.quickOpen", () => bridge.notify("shell.action", { action: "argus.desktop.quickOpen" }));
  shim.commands.registerCommand("argus.desktop.openFile", async () => {
    // Starts in the folder of the file being edited, else in the first folder of the window.
    const active = vscode.window.activeTextEditor?.document.uri;
    const defaultUri = active?.scheme === "file" ? vscode.Uri.file(path.dirname(active.fsPath)) : vscode.workspace.workspaceFolders?.[0]?.uri;
    const picked = await vscode.window.showOpenDialog({ defaultUri, canSelectFiles: true, canSelectFolders: false, canSelectMany: true, title: "Open File", openLabel: "Open" });
    for (const uri of picked ?? []) {
      await vscode.window.showTextDocument(uri);
    }
  });
  // Not in the palette: other commands (and main, for workbench.action.openSettingsJson) open a path in the editor.
  // A line (and column), 1-based, puts the cursor there and scrolls to it (Go to File's "file:line").
  shim.commands.registerCommand("argus.desktop.openInEditor", async (file: unknown, line?: unknown, column?: unknown) => {
    const row = Number(line);
    if (Number.isInteger(row) && row >= 1) {
      const at = new vscode.Position(row - 1, Math.max(0, (Number(column) || 1) - 1));
      await vscode.window.showTextDocument(vscode.Uri.file(String(file)), { selection: new vscode.Range(at, at) });
      return;
    }
    await vscode.window.showTextDocument(vscode.Uri.file(String(file)));
  });
  // The Explorer renamed a file or folder: its open editor tabs follow it (tabs with unsaved changes stay, with a warning).
  shim.commands.registerCommand("argus.desktop.fileRenamed", async (from: unknown, to: unknown) => {
    const kept = await shim.window.editors.renamed(String(from), String(to));
    shim.window.editors.resumeWatchers();
    if (kept.length > 0) {
      void vscode.window.showWarningMessage(`${kept.join(", ")} ${kept.length > 1 ? "have" : "has"} unsaved changes and still point${kept.length > 1 ? "" : "s"} to the old name. Saving creates the old file again.`);
    }
  });
  // The terminal panel belongs to the window page: these only forward (the palette and menus reach them by name).
  for (const name of ["toggleTerminal", "killTerminal", "clearTerminal", "maximizeTerminal"]) {
    shim.commands.registerCommand(`argus.desktop.${name}`, () => bridge.notify("shell.action", { action: `argus.desktop.${name}` }));
  }
  shim.commands.registerCommand("argus.desktop.selectTheme", async () => {
    const config = vscode.workspace.getConfiguration("argus.desktop");
    const current = String(config.get("theme") ?? "");
    const system = { label: "System", description: "Dark or Light Modern, as the OS is", name: "" };
    const items = [system, ...THEME_NAMES.map((name) => ({ label: name, description: "", name }))];
    // The current one first: it is highlighted when the list opens, so nothing changes until you move.
    const at = items.findIndex((item) => item.name === current);
    if (at >= 0) {
      const [item] = items.splice(at, 1);
      items.unshift({ ...item, description: "current" });
    }
    try {
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: "Choose a colour theme (arrows to preview)",
        onDidSelectItem: (item: unknown) => bridge.notify("theme.preview", { name: (item as (typeof items)[number]).name })
      });
      if (picked) {
        await config.update("theme", picked.name, true);
      }
    } finally {
      bridge.notify("theme.preview", {});
    }
  });
  shim.commands.registerCommand("argus.desktop.newTerminal", (cwd?: unknown) => {
    // A folder (the Explorer's Open in Terminal) starts the shell there.
    vscode.window.createTerminal(typeof cwd === "string" && cwd ? { cwd } : undefined).show();
  });
}
