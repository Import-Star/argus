// Electron main process of Argus Desktop: one window, one extension host (a utility process), and the state the
// extension host must not own itself (globalState, settings, secrets), so several hosts can share it later.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { URI } from "vscode-uri";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, safeStorage, session, shell, Tray, utilityProcess } from "electron";
import type { UtilityProcess } from "electron";
import { Bridge } from "../exthost/bridge.ts";
import { chordMatches, resolveKeybindings } from "../shared/keybinding.ts";
import type { Contributes } from "../shared/menus.ts";
import { desktopDefaults } from "../shared/desktopPackage.ts";
import { LayoutStore } from "./layoutStore.ts";
import { attentionCount, trayMenu, trayTooltip } from "./tray.ts";
import { readJson, StateFile } from "./jsonFile.ts";
import { LogFiles } from "./logFiles.ts";
import { notificationFor, shouldNotify } from "./notifications.ts";
import { parseArgs } from "./options.ts";
import { registerPrivilegedSchemes, registerProtocols } from "./protocols.ts";
import { SecretStore } from "./secretStore.ts";
import { SettingsStore } from "./settingsStore.ts";
import { createHash } from "node:crypto";
import type { PanelEntry } from "./webviewProtocol.ts";
import type { ThemeKind } from "../shared/theme.ts";

registerPrivilegedSchemes();

if (process.env.ARGUS_DESKTOP_USER_DATA) {
  app.setPath("userData", path.resolve(process.env.ARGUS_DESKTOP_USER_DATA));
} else {
  app.setName("Argus Desktop");
}

// out/desktop/main.js -> the extension root is two folders up (the repo in development).
const extensionRoot = path.resolve(__dirname, "..", "..");
const SHELL_CHANNEL = "argus:shell";
const FORWARDED_FROM_SHELL = new Set(["shell.ready", "webview.loaded", "webview.message", "webview.viewState", "webview.state", "webview.closed", "statusbar.click", "tree.event", "quickinput.event", "progress.cancel", "command.run"]);
const FORWARDED_TO_SHELL = new Set([
  "webview.create",
  "webview.html",
  "webview.options",
  "webview.title",
  "webview.icon",
  "webview.postMessage",
  "webview.reveal",
  "webview.dispose",
  "log.append",
  "log.replace",
  "log.show",
  "statusbar.set",
  "statusbar.dispose",
  "tree.register",
  "tree.props",
  "tree.refresh",
  "tree.reveal",
  "tree.reply",
  "tree.dispose",
  "quickinput.show",
  "quickinput.update",
  "quickinput.hide",
  "progress.start",
  "progress.report",
  "progress.end",
  "context.set",
  "commands.changed",
  "exthost.activated",
  "exthost.failed"
]);

const options = parseArgs(process.argv.slice(1));
const themeKind = (): ThemeKind => (nativeTheme.shouldUseDarkColors ? "dark" : "light");

let mainWindow: BrowserWindow | undefined;
let host: UtilityProcess | undefined;
let hostBridge: Bridge | undefined;
const panels = new Map<string, PanelEntry>();
let knownCommands: string[] = [];
let hostState: { kind: "activated" | "failed"; error?: string } | undefined;
// Visible status bar items by id, for the tray's "N need you" count.
const statusItems = new Map<string, { text: string; visible: boolean }>();
let refreshTray: () => void = () => {};
let closeToTray: () => boolean = () => false;

const sendToShell = (message: unknown) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(SHELL_CHANNEL, message);
  }
};
const shellEvent = (name: string, params: unknown) => sendToShell({ kind: "event", name, params });

// Requests to the window page that wait for an answer (toasts with buttons).
let nextShellRequest = 1;
const shellRequests = new Map<number, (value: unknown) => void>();
function askShell<T>(method: string, params: unknown): Promise<T> {
  return new Promise<T>((resolve) => {
    const id = nextShellRequest++;
    shellRequests.set(id, resolve as (value: unknown) => void);
    sendToShell({ kind: "request", id, method, params });
  });
}

function folderPath(argument: unknown): string | undefined {
  if (typeof argument === "string") {
    return argument;
  }
  if (argument && typeof argument === "object" && typeof (argument as { path?: unknown }).path === "string") {
    return URI.from({ scheme: (argument as { scheme?: string }).scheme ?? "file", path: (argument as { path: string }).path }).fsPath;
  }
  return undefined;
}

// The menus, commands and keybindings the window page shows come from the extension's package.json.
function readContributes(): Contributes {
  try {
    const packageJSON = JSON.parse(fs.readFileSync(path.join(extensionRoot, "package.json"), "utf8"));
    const { commands, menus, keybindings, views, viewsWelcome } = packageJSON.contributes ?? {};
    return { commands, menus, keybindings, views, viewsWelcome };
  } catch {
    return {};
  }
}

async function boot(): Promise<void> {
  const userData = app.getPath("userData");
  const contributes = readContributes();
  const keybindings = resolveKeybindings(contributes.keybindings, process.platform);
  const logs = new LogFiles(path.join(userData, "logs"));
  const folder = options.folder && fs.existsSync(options.folder) ? options.folder : undefined;
  const folders = folder ? [folder] : [];
  const workspaceKey = createHash("sha256").update(folder ?? "").digest("hex").slice(0, 16);
  const layoutStore = new LayoutStore(path.join(userData, "layouts"), workspaceKey);
  const layout = layoutStore.load();
  const globalState = new StateFile(path.join(userData, "globalState.json"));
  const workspaceState = new StateFile(path.join(userData, "workspaceState", `${folder ? workspaceKey : "no-folder"}.json`));
  const settings = new SettingsStore(path.join(userData, "settings.json"), folder);
  const secrets = new SecretStore(path.join(userData, "secrets.json"), {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (buffer) => safeStorage.decryptString(buffer)
  });
  if (options.folder && !folder) {
    logs.append("Argus Desktop", `--folder ${options.folder} does not exist; opening without a folder.\n`);
  }

  registerProtocols(session.defaultSession, {
    shellDir: path.join(__dirname, "shell"),
    panel: (id) => panels.get(id),
    theme: themeKind
  });

  // Electron's default menu has Reload (which would empty the window: the extension host still owns the panels)
  // and Close Window (Ctrl+W). Keep only what text editing needs.
  const editMenu: Electron.MenuItemConstructorOptions = { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" } as Electron.MenuItemConstructorOptions] : []),
    editMenu,
    ...(app.isPackaged ? [] : [{ label: "Developer", submenu: [{ role: "toggleDevTools" }] } as Electron.MenuItemConstructorOptions])
  ]));

  const desktopPackage = readJson<Parameters<typeof desktopDefaults>[0]>(path.join(extensionRoot, "desktop", "package.desktop.json"), undefined);
  const defaults = desktopDefaults(desktopPackage, process.platform);
  closeToTray = () => {
    const user = settings.read().user["argus.desktop.closeToTray"];
    return typeof user === "boolean" ? user : defaults["argus.desktop.closeToTray"] === true;
  };

  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    title: "Argus Desktop",
    backgroundColor: themeKind() === "dark" ? "#1f1f1f" : "#ffffff",
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false }
  });
  mainWindow = window;
  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  // Nothing but our own pages may load in the window or its frames.
  window.webContents.on("will-frame-navigate", (event) => {
    if (!/^argus-(shell|webview):/i.test(event.url)) {
      event.preventDefault();
    }
  });
  // Shortcuts are caught here, before the page or a webview frame sees them, so they work wherever the focus is.
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") {
      return;
    }
    const hit = keybindings.find((binding) => chordMatches(binding.chord, input));
    if (hit) {
      event.preventDefault();
      shellEvent("shell.key", { command: hit.command, args: hit.args, when: hit.when });
    }
  });
  window.on("focus", () => hostBridge?.notify("window.focus", { focused: true }));
  window.on("blur", () => hostBridge?.notify("window.focus", { focused: false }));
  // Close to tray: the window hides, the extension host and the chats keep running.
  window.on("close", (event) => {
    if (!quitting && closeToTray()) {
      event.preventDefault();
      window.hide();
    }
  });
  // A crashed or killed window page is reloaded; its panels, tabs, status bar and tree state are replayed by the
  // extension host when the new page says it is ready (the same path as a second shell.ready).
  window.webContents.on("render-process-gone", (_event, details) => {
    appLog(`The window page stopped (${details.reason}); reloading it.\n`);
    if (!quitting && !window.isDestroyed()) {
      void window.loadURL("argus-shell://app/index.html").catch((error) => appLog(`Reloading the window page failed: ${error}\n`));
    }
  });
  window.on("closed", () => {
    mainWindow = undefined;
    for (const resolve of shellRequests.values()) {
      resolve(undefined);
    }
    shellRequests.clear();
  });
  const onTheme = () => shellEvent("theme.changed", { kind: themeKind() });
  nativeTheme.on("updated", onTheme);

  // The extension host.
  const appLog = (text: string) => {
    logs.append("Argus Desktop", text);
    shellEvent("log.append", { channel: "Argus Desktop", text });
  };
  const hostLog = (line: string) => appLog(`[exthost] ${line}\n`);
  const child = utilityProcess.fork(path.join(__dirname, "exthost.js"), [], { serviceName: "Argus extension host", stdio: "pipe", env: { ...process.env } as Record<string, string> });
  host = child;
  child.stdout?.on("data", (chunk) => hostLog(String(chunk).trimEnd()));
  child.stderr?.on("data", (chunk) => hostLog(String(chunk).trimEnd()));
  child.on("exit", (code) => {
    hostLog(`exited with code ${code}`);
    host = undefined;
    if (!quitting) {
      shellEvent("shell.notice", { severity: "error", message: `The Argus extension host stopped (exit code ${code}). Close the window and open it again.` });
    }
  });
  const bridge = new Bridge(
    {
      post: (message) => child.postMessage(message),
      listen(listener) {
        const wrapped = (message: unknown) => listener(message);
        child.on("message", wrapped);
        return () => void child.off("message", wrapped);
      }
    },
    hostLog
  );
  hostBridge = bridge;

  // Events the window page needs to see (and the log files).
  for (const name of FORWARDED_TO_SHELL) {
    bridge.on(name, (params) => {
      if (name === "log.append") {
        logs.append(params.channel, params.text);
      } else if (name === "log.replace") {
        logs.replace(params.channel, params.text);
      } else if (name === "commands.changed") {
        knownCommands = params.commands;
      } else if (name === "statusbar.set") {
        statusItems.set(params.id, { text: params.text, visible: params.visible });
        refreshTray();
      } else if (name === "statusbar.dispose") {
        statusItems.delete(params.id);
        refreshTray();
      } else if (name === "webview.create") {
        // A replay for a reloaded window page names a panel that is already known: keep its page and state.
        const known = panels.get(params.id);
        panels.set(params.id, { html: known?.html ?? "", seq: known?.seq ?? 0, roots: params.options?.localResourceRoots ?? known?.roots ?? [], state: params.state ?? known?.state });
      } else if (name === "webview.html") {
        const entry = panels.get(params.id);
        if (entry) {
          entry.html = params.html;
          entry.seq = params.seq;
        }
      } else if (name === "webview.options") {
        const entry = panels.get(params.id);
        if (entry) {
          entry.roots = params.options.localResourceRoots;
        }
      } else if (name === "webview.dispose") {
        panels.delete(params.id);
      } else if (name === "exthost.activated") {
        hostState = { kind: "activated" };
        // The window opens on the board, unless last time's layout has it as a tab.
        if (!layout.tabs.some((tab) => tab.viewType === "argusControlCenter")) {
          bridge.notify("command.run", { command: "argus.openControlCenter", args: [] });
        }
      } else if (name === "exthost.failed") {
        hostState = { kind: "failed", error: params.error };
        appLog(`Extension failed to activate: ${params.error}\n`);
      }
      shellEvent(name, params);
    });
  }

  // State the host asks us to keep.
  bridge.handle("state.update", ({ scope, key, value }) => (scope === "global" ? globalState : workspaceState).update(key, value));
  const flatSettings = () => {
    const current = settings.read();
    return { ...current.user, ...current.workspace };
  };
  bridge.handle("settings.update", async ({ scope, key, value }) => {
    await settings.update(scope, key, value);
    shellEvent("settings.changed", { settings: flatSettings() });
  });
  bridge.handle("layout.save", ({ layout: next, final }) => layoutStore.save(next, { final: Boolean(final) }));
  bridge.handle("secrets.get", ({ key }) => secrets.get(key));
  bridge.handle("secrets.store", ({ key, value }) => secrets.store(key, value));
  bridge.handle("secrets.delete", ({ key }) => secrets.delete(key));
  bridge.handle("clipboard.write", ({ text }) => clipboard.writeText(String(text)));
  bridge.handle("clipboard.read", () => clipboard.readText());
  bridge.handle("shell.openExternal", async ({ url }: { url: string }) => {
    if (/^file:/i.test(url)) {
      return (await shell.openPath(fileURLToPath(url))) === "";
    }
    if (/^(https?|mailto):/i.test(url)) {
      await shell.openExternal(url);
      return true;
    }
    appLog(`Refused to open ${url.split(":")[0]}: link.\n`);
    return false;
  });

  // Dialogs: native, over the window.
  const parent = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined);
  const showOpen = (properties: Electron.OpenDialogOptions["properties"], more: Electron.OpenDialogOptions = {}) => {
    const dialogOptions: Electron.OpenDialogOptions = { ...more, properties };
    const target = parent();
    return target ? dialog.showOpenDialog(target, dialogOptions) : dialog.showOpenDialog(dialogOptions);
  };
  bridge.handle("dialog.pickFolder", async () => {
    const result = await showOpen(["openDirectory", "createDirectory"], { title: "Choose a folder" });
    return result.canceled ? undefined : result.filePaths[0];
  });
  bridge.handle("dialog.open", async (params: { canSelectFiles?: boolean; canSelectFolders?: boolean; canSelectMany?: boolean; openLabel?: string; title?: string; defaultUri?: string; filters?: Record<string, string[]> }) => {
    const properties: NonNullable<Electron.OpenDialogOptions["properties"]> = [];
    if (params.canSelectFiles ?? true) {
      properties.push("openFile");
    }
    if (params.canSelectFolders) {
      properties.push("openDirectory");
    }
    if (params.canSelectMany) {
      properties.push("multiSelections");
    }
    const result = await showOpen(properties, {
      title: params.title,
      buttonLabel: params.openLabel,
      defaultPath: params.defaultUri,
      filters: params.filters ? Object.entries(params.filters).map(([name, extensions]) => ({ name, extensions })) : undefined
    });
    return result.canceled ? undefined : result.filePaths;
  });
  bridge.handle("dialog.save", async (params: { title?: string; saveLabel?: string; defaultUri?: string; filters?: Record<string, string[]> }) => {
    const saveOptions: Electron.SaveDialogOptions = {
      title: params.title,
      buttonLabel: params.saveLabel,
      defaultPath: params.defaultUri,
      filters: params.filters ? Object.entries(params.filters).map(([name, extensions]) => ({ name, extensions })) : undefined
    };
    const target = parent();
    const result = target ? await dialog.showSaveDialog(target, saveOptions) : await dialog.showSaveDialog(saveOptions);
    return result.canceled ? undefined : result.filePath;
  });

  // A message that arrives while the window is not in front also goes to the OS notification centre; clicking it
  // brings the window forward.
  const liveNotifications = new Set<Electron.Notification>();
  const notifyIfBackground = (params: { severity: "info" | "warning" | "error"; message: string; detail?: string }) => {
    const target = parent();
    if (!shouldNotify({ windowFocused: Boolean(target?.isFocused()), supported: Notification.isSupported(), disabled: Boolean(process.env.ARGUS_DESKTOP_NO_NOTIFICATIONS) })) {
      return;
    }
    const notification = new Notification({ ...notificationFor(params), silent: params.severity === "info" });
    liveNotifications.add(notification);
    notification.on("click", () => {
      const win = parent();
      if (win) {
        if (win.isMinimized()) {
          win.restore();
        }
        win.show();
        win.focus();
      }
    });
    notification.on("close", () => liveNotifications.delete(notification));
    notification.show();
  };

  // Messages: a modal one is a native dialog, any other a toast in the window.
  bridge.handle("ui.showMessage", async (params: { severity: "info" | "warning" | "error"; message: string; modal: boolean; detail?: string; items: Array<{ handle: number; title: string; isCloseAffordance?: boolean }> }) => {
    if (!params.modal) {
      notifyIfBackground(params);
      return askShell<number | undefined>("ui.showMessage", params);
    }
    const buttons = params.items.map((item) => item.title);
    const close = params.items.findIndex((item) => item.isCloseAffordance);
    let cancelId = close;
    if (close < 0) {
      buttons.push(params.items.length ? "Cancel" : "OK");
      cancelId = params.items.length ? buttons.length - 1 : 0;
    }
    const messageOptions: Electron.MessageBoxOptions = { type: params.severity === "info" ? "info" : params.severity === "warning" ? "warning" : "error", message: params.message, detail: params.detail, buttons, cancelId, defaultId: 0, noLink: true };
    const target = parent();
    const result = target ? await dialog.showMessageBox(target, messageOptions) : await dialog.showMessageBox(messageOptions);
    const picked = params.items[result.response];
    return picked && result.response !== close ? picked.handle : undefined;
  });

  // VS Code's own commands that Argus calls.
  bridge.handle("command.execute", async ({ command, args }: { command: string; args?: unknown[] }) => {
    switch (command) {
      case "workbench.action.openSettings":
        // The Argus settings live in the Control Center's Settings tab (which has no way to take a search query).
        bridge.notify("command.run", { command: "argus.openSettings", args: [] });
        return undefined;
      case "workbench.action.openSettingsJson": {
        const file = path.join(userData, "settings.json");
        if (!fs.existsSync(file)) {
          fs.mkdirSync(userData, { recursive: true });
          fs.writeFileSync(file, "{}\n");
        }
        await shell.openPath(file);
        return undefined;
      }
      case "workbench.action.openEditorAtIndex":
        shellEvent("tab.focusIndex", { index: Number(args?.[0] ?? 0) });
        return undefined;
      case "vscode.openFolder": {
        const target = folderPath(args?.[0]);
        if (!target) {
          throw new Error("vscode.openFolder needs a folder.");
        }
        // Another window would be a second process sharing this profile; it waits for the multi-window work.
        appLog(`vscode.openFolder is not available yet in Argus Desktop (${target}).
`);
        void askShell("ui.showMessage", { severity: "info", message: "Opening another folder in a new window is not available yet in Argus Desktop.", modal: false, items: [] });
        return undefined;
      }
      default:
        if (/^workbench\.action\.focus.*EditorGroup$/.test(command)) {
          // One group of tabs: it is the one with the focus already.
          return undefined;
        }
        throw new Error(`command '${command}' not found`);
    }
  });

  // The window page.
  ipcMain.on(SHELL_CHANNEL, (event, message: { kind: string; name?: string; params?: any; id?: number; result?: unknown }) => {
    if (event.sender !== mainWindow?.webContents) {
      return;
    }
    if (message.kind === "response") {
      shellRequests.get(message.id as number)?.(message.result);
      shellRequests.delete(message.id as number);
    } else if (message.kind === "event" && message.name) {
      if (message.name === "shell.ready") {
        // A second shell.ready is a reloaded page (a crash): answers it was waiting for will never come.
        if (shellReadyCount++ > 0) {
          for (const resolve of shellRequests.values()) {
            resolve(undefined);
          }
          shellRequests.clear();
        }
        shellEvent("shell.init", { theme: themeKind(), logs: logs.snapshot(), commands: knownCommands, folder, host: hostState, contributes, keybindings, platform: process.platform, settings: flatSettings() });
      }
      if (message.name === "shell.edit") {
        const contents = mainWindow?.webContents;
        const action = message.params?.action;
        if (contents && (action === "cut" || action === "copy" || action === "paste" || action === "selectAll")) {
          const run = { cut: () => contents.cut(), copy: () => contents.copy(), paste: () => contents.paste(), selectAll: () => contents.selectAll() };
          run[action as keyof typeof run]();
        }
        return;
      }
      if (message.name === "webview.state") {
        const entry = panels.get(message.params?.id);
        if (entry) {
          entry.state = message.params.state;
        }
      }
      if (FORWARDED_FROM_SHELL.has(message.name)) {
        if (message.name === "webview.closed") {
          panels.delete(message.params?.id);
        }
        bridge.notify(message.name, message.params);
      }
    }
  });

  // Settings edited outside the app (settings.json, the workspace's .vscode/settings.json).
  const watchers: fs.FSWatcher[] = [];
  let settingsTimer: NodeJS.Timeout | undefined;
  const settingsChanged = () => {
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => {
      const current = settings.readIfValid();
      if (current) {
        bridge.notify("settings.changed", current);
        shellEvent("settings.changed", { settings: { ...current.user, ...current.workspace } });
      } else {
        appLog("settings.json could not be read; keeping the last good settings.\n");
      }
    }, 150);
  };
  // Watch the folder: editors replace the file by renaming, which ends a watch on the file itself.
  const watchFile = (file: string): boolean => {
    try {
      const name = path.basename(file);
      const watcher = fs.watch(path.dirname(file), (_event, changed) => {
        if (!changed || changed === name) {
          settingsChanged();
        }
      });
      watcher.on("error", () => {});
      watchers.push(watcher);
      return true;
    } catch (error) {
      appLog(`Not watching ${file}: ${(error as Error).message}\n`);
      return false;
    }
  };
  watchFile(path.join(userData, "settings.json"));
  const workspaceFile = settings.workspaceFile;
  if (workspaceFile) {
    // Never create <folder>/.vscode: if it is missing, wait for it to appear.
    const dir = path.dirname(workspaceFile);
    if (fs.existsSync(dir)) {
      watchFile(workspaceFile);
    } else {
      try {
        const parent = fs.watch(path.dirname(dir), (_event, changed) => {
          if (changed === path.basename(dir) && fs.existsSync(dir)) {
            parent.close();
            watchers.splice(watchers.indexOf(parent), 1);
            watchFile(workspaceFile);
            settingsChanged();
          }
        });
        parent.on("error", () => {});
        watchers.push(parent);
      } catch (error) {
        appLog(`Not watching ${workspaceFile}: ${(error as Error).message}\n`);
      }
    }
  }
  // The tray: Show, how many sessions need you, Quit.
  const iconFile = path.join(extensionRoot, "media", "icon.png");
  let tray: Tray | undefined;
  const showWindow = () => {
    const win = parent();
    if (win) {
      if (win.isMinimized()) {
        win.restore();
      }
      win.show();
      win.focus();
    }
  };
  refreshTray = () => {
    if (!tray || tray.isDestroyed()) {
      return;
    }
    const count = attentionCount(statusItems.values());
    tray.setToolTip(trayTooltip(count));
    tray.setContextMenu(
      Menu.buildFromTemplate(
        trayMenu(count).map((item) => ({ label: item.label, type: item.type, enabled: item.enabled, click: item.action === "show" ? showWindow : item.action === "quit" ? () => app.quit() : undefined }))
      )
    );
  };
  if (fs.existsSync(iconFile)) {
    try {
      tray = new Tray(nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16 }));
      tray.on("click", showWindow);
      refreshTray();
    } catch (error) {
      appLog(`No tray icon: ${(error as Error).message}\n`);
    }
  }
  trayState = { count: () => attentionCount(statusItems.values()), tray: () => tray };
  app.once("will-quit", () => {
    tray?.destroy();
    clearTimeout(settingsTimer);
    watchers.forEach((watcher) => watcher.close());
  });

  bridge.notify("init", {
    extensionRoot,
    userDataDir: userData,
    unpackaged: !app.isPackaged,
    folders,
    settings: settings.read(),
    globalState: globalState.all(),
    workspaceState: workspaceState.all(),
    layout,
    focused: true,
    themeKind: themeKind() === "light" ? 1 : 2
  });

  if (!fs.existsSync(path.join(extensionRoot, "out", "extension.js"))) {
    hostLog("out/extension.js is missing; run npm run compile first.");
  }
  await window.loadURL("argus-shell://app/index.html");
  if (process.env.ARGUS_DESKTOP_DEVTOOLS) {
    window.webContents.openDevTools({ mode: "detach" });
  }
}

let quitting = false;
let shellReadyCount = 0;
// What tests read through the main process (app.evaluate cannot see module scope).
let trayState: { count(): number; tray(): Tray | undefined } | undefined;
(globalThis as Record<string, unknown>).__argusDesktopTray = () => ({ count: trayState?.count() ?? 0, exists: Boolean(trayState?.tray() && !trayState.tray()!.isDestroyed()), tooltip: trayState?.count() === undefined ? "" : trayTooltip(trayState.count()), closeToTray: closeToTray() });
app.on("before-quit", (event) => {
  if (quitting) {
    return;
  }
  quitting = true;
  const child = host;
  const bridge = hostBridge;
  if (!child || !bridge) {
    return;
  }
  // Let the extension dispose itself, then stop the process; never wait more than 3 seconds.
  event.preventDefault();
  const done = () => {
    child.kill();
    app.quit();
  };
  const timer = setTimeout(done, 3000);
  bridge.call("shutdown").then(
    () => {
      clearTimeout(timer);
      done();
    },
    () => {
      clearTimeout(timer);
      done();
    }
  );
});
app.on("window-all-closed", () => app.quit());

void app.whenReady().then(boot).catch((error) => {
  process.stderr.write(`Argus Desktop failed to start: ${error?.stack ?? error}\n`);
  app.exit(1);
});
