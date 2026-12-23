// Electron main process of Argus Desktop. One process, any number of windows: each window has its own extension host
// (a utility process) scoped to its folder; this process owns what they share (globalState, user settings, secrets),
// tells every host when another changes them, routes argus:// links, and keeps the tray, the menu and the recent list.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, safeStorage, session, shell, Tray } from "electron";
import { argusLinksIn, folderKey, ARGUS_SCHEME, routeLink } from "../shared/argusUri.ts";
import { aboutText } from "../shared/credits.ts";
import { decideOpen, openSetting, recentName } from "../shared/folders.ts";
import { configScalar } from "../shared/product.ts";
import { desktopCommands, desktopDefaults } from "../shared/desktopPackage.ts";
import type { DesktopPackage } from "../shared/desktopPackage.ts";
import { resolveKeybindings } from "../shared/keybinding.ts";
import type { Contributes } from "../shared/menus.ts";
import type { Theme } from "../shared/theme.ts";
import { resolveTheme } from "../shared/themeCatalog.ts";
import { isWorkspaceFile } from "../shared/workspaceFile.ts";
import { AppWindow, folderSlot, readWorkspaceFile, SHELL_CHANNEL } from "./appWindow.ts";
import type { AppServices } from "./appWindow.ts";
import { HostHub } from "./hostHub.ts";
import { readJson, StateFile } from "./jsonFile.ts";
import { applyLoginShellPath } from "./loginShell.ts";
import { osIntegrationAllowed } from "./osIntegration.ts";
import { parseArgs } from "./options.ts";
import { registerPrivilegedSchemes, registerProtocols } from "./protocols.ts";
import { BoundsStore, RecentFolders } from "./recentFolders.ts";
import { SecretStore } from "./secretStore.ts";
import { SettingsStore } from "./settingsStore.ts";
import { IMPORT_ANSWER_KEY, mergeImports, vscodeSettingsPaths } from "./settingsImport.ts";
import { attentionCount, trayMenu, trayTooltip } from "./tray.ts";
import { UpdateController } from "./update/controller.ts";
import type { UpdateState } from "./update/controller.ts";
import { queryDaemonStatus } from "./update/daemonStatus.ts";
import { dryInstall, feedOverride, isDeveloperIdSigned, UPDATE_SETTING, updatesAllowed } from "./update/policy.ts";

registerPrivilegedSchemes();

// out/desktop/main.js -> the extension root is two folders up (the repo in development, app.asar when installed).
const extensionRoot = path.resolve(__dirname, "..", "..");

// The product name is defined only in desktop/electron-builder.yml: the packaging script copies it into the installed
// app's package.json, and a development run reads the file.
function productName(): string {
  try {
    const packaged = JSON.parse(fs.readFileSync(path.join(extensionRoot, "package.json"), "utf8")).productName;
    if (typeof packaged === "string" && packaged) {
      return packaged;
    }
    return configScalar(fs.readFileSync(path.join(extensionRoot, "desktop", "electron-builder.yml"), "utf8"), "productName") ?? "Argus Desktop";
  } catch {
    return "Argus Desktop";
  }
}
const PRODUCT = productName();

if (process.env.ARGUS_DESKTOP_USER_DATA) {
  app.setPath("userData", path.resolve(process.env.ARGUS_DESKTOP_USER_DATA));
} else {
  app.setName(PRODUCT);
}
// The theme every window shows: argus.desktop.theme (user settings), or the one being tried in the theme picker.
let previewTheme: string | undefined;
let shownTheme: Theme | undefined;
let shownSetting = "";
const theme = (): Theme => {
  const setting = String(previewTheme ?? userSetting("argus.desktop.theme") ?? "");
  if (!shownTheme || shownSetting !== setting) {
    shownSetting = setting;
    shownTheme = resolveTheme(setting, nativeTheme.shouldUseDarkColors);
  }
  return shownTheme;
};
// Native menus, dialogs and title bars go dark or light with a named theme; without one they follow the OS again.
let forcedNativeTheme = false;
function applyNativeTheme(): void {
  const current = theme();
  if (current.name) {
    forcedNativeTheme = true;
    nativeTheme.themeSource = current.kind;
  } else if (forcedNativeTheme) {
    forcedNativeTheme = false;
    nativeTheme.themeSource = "system";
    shownTheme = undefined;
  }
}

let quitting = false;
// Every window by its id; a window is found again by what it has open (its slot: the folder or .code-workspace file).
const windows = new Map<string, AppWindow>();
const bySlot = (slot: string): AppWindow | undefined => [...windows.values()].find((window) => window.isAlive() && window.slot === slot);
const byContents = new Map<number, AppWindow>();
let nextWindowId = 1;
let services: AppServices | undefined;
let desktopPackage: DesktopPackage | undefined;
let refreshTray: () => void = () => {};
let refreshMenu: () => void = () => {};
let closeToTray: () => boolean = () => false;
let tray: Tray | undefined;
let updates: UpdateController | undefined;
let userSetting: (key: string) => unknown = () => undefined;
let updateState: UpdateState = { kind: "idle" };

// "Restart to Update (1.2.3)", or the link to the release page for an unsigned Mac build; undefined when nothing waits.
function updateLabel(): string | undefined {
  return updateState.kind === "ready" ? `Restart to Update (${updateState.version})` : updateState.kind === "manual" ? `Version ${updateState.version} Available...` : undefined;
}

// Whether the installed app has a Developer ID signature (macOS only; an unsigned build cannot install updates).
function macSigned(): Promise<boolean> {
  return new Promise((resolve) => {
    const bundle = path.resolve(process.execPath, "..", "..", "..");
    execFile("codesign", ["-dvv", bundle], (_error, _stdout, stderr) => resolve(isDeveloperIdSigned(stderr)));
  });
}

// Starts the auto-updater when this run may update itself (an installed app, or a test run with a feed override).
async function startUpdates(settings: SettingsStore, defaultOn: boolean): Promise<void> {
  if (!updatesAllowed(app.isPackaged)) {
    return;
  }
  const { autoUpdater } = await import("electron-updater");
  const feed = feedOverride(app.isPackaged);
  if (feed) {
    // An unpackaged app has no app-update.yml; the updater reads a dev one from the app folder at download time, so
    // point it at one written here (the feed is only ever the override, never GitHub).
    const devConfig = path.join(app.getPath("userData"), "dev-app-update.yml");
    fs.writeFileSync(devConfig, `provider: generic
url: ${JSON.stringify(feed)}
`);
    autoUpdater.updateConfigPath = devConfig;
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.setFeedURL({ provider: "generic", url: feed });
  }
  const installs: string[] = [];
  const logLines: string[] = [];
  const note = (line: string) => {
    logLines.push(line);
    logLines.splice(0, Math.max(0, logLines.length - 50));
    process.stderr.write(`Argus Desktop updates: ${line}
`);
  };
  const logged = (level: string) => (message?: unknown) => note(`${level}: ${typeof message === "string" ? message : message instanceof Error ? message.message : JSON.stringify(message)}`);
  autoUpdater.logger = { info: logged("info"), warn: logged("warn"), error: logged("error"), debug: () => {} };
  const front = () => [...windows.values()].find((window) => window.isAlive() && window.window.isVisible()) ?? [...windows.values()].find((window) => window.isAlive());
  updates = new UpdateController({
    updater: autoUpdater as never,
    currentVersion: app.getVersion(),
    productName: PRODUCT,
    platform: process.platform,
    autoEnabled: () => {
      const user = settings.readUser()[UPDATE_SETTING];
      return typeof user === "boolean" ? user : defaultOn;
    },
    isSigned: macSigned,
    daemonStatus: () => queryDaemonStatus(),
    prepareQuit: async () => {
      const live = [...windows.values()];
      for (const window of live) {
        if (window.isAlive() && !(await window.confirmUnsaved())) {
          return false;
        }
      }
      if (dryInstall(app.isPackaged)) {
        return true; // the test run records the install and keeps running
      }
      quitting = true;
      await Promise.all([...live.map((window) => window.shutdown()), ...closing]).catch(() => {});
      return true;
    },
    installFailed: (message) => {
      // prepareQuit already shut every window's extension host down, so the app cannot carry on: start it again.
      note(`install failed, restarting: ${message}`);
      app.relaunch();
      app.exit(0);
    },
    recordInstall: dryInstall(app.isPackaged) ? () => void installs.push(new Date().toISOString()) : undefined,
    initialDelayMs: Number(process.env.ARGUS_DESKTOP_UPDATE_DELAY_MS) || undefined,
    ui: {
      toast: async (message, buttons) => {
        const target = front();
        if (!target) {
          return undefined;
        }
        return target.askShell<number | undefined>("ui.showMessage", { severity: "info", message, modal: false, items: buttons });
      },
      ask: async (message, detail, buttons) => {
        const focused = BrowserWindow.getFocusedWindow();
        const options = { type: "question" as const, message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true };
        const result = focused ? await dialog.showMessageBox(focused, options) : await dialog.showMessageBox(options);
        return result.response;
      },
      openExternal: (url) => void shell.openExternal(url),
      stateChanged: (state) => {
        updateState = state;
        refreshMenu();
        refreshTray();
      },
      log: note
    }
  });
  await updates.start();
  const hooks = globalThis as Record<string, unknown>;
  hooks.__argusDesktopUpdate = () => ({ state: updates?.state, installs: installs.length, log: logLines, signedMac: process.platform === "darwin" });
  hooks.__argusDesktopUpdateCheck = () => updates?.check(true);
  hooks.__argusDesktopUpdateRestart = () => updates?.restart();
}
// Links that arrive before the app is ready (macOS open-url, the launch command line).
const earlyLinks: string[] = [];
// Hosts of windows that were closed and are still saving their layout; quitting waits for them.
const closing = new Set<Promise<void>>();

// The menus, commands and keybindings the window page shows come from the extension's package.json, plus the
// commands only the desktop app has.
function readContributes(): Contributes {
  try {
    const packageJSON = JSON.parse(fs.readFileSync(path.join(extensionRoot, "package.json"), "utf8"));
    const { commands, menus, keybindings, views, viewsWelcome } = packageJSON.contributes ?? {};
    return { commands: [...(commands ?? []), ...desktopCommands(desktopPackage)], menus, keybindings, views, viewsWelcome };
  } catch {
    return {};
  }
}

// homepage and bugs.url of the extension's package.json: where About and Help send the user.
function readPackageFields(): { homepage?: string; issues?: string } {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(extensionRoot, "package.json"), "utf8"));
    return { homepage: typeof pkg.homepage === "string" ? pkg.homepage : undefined, issues: typeof pkg.bugs?.url === "string" ? pkg.bugs.url : undefined };
  } catch {
    return {};
  }
}

// THIRD_PARTY_NOTICES.txt: next to app.asar in an installed app (resources/), in out/desktop/ after a build.
async function openNotices(): Promise<void> {
  const candidates = [path.join(process.resourcesPath ?? "", "THIRD_PARTY_NOTICES.txt"), path.join(__dirname, "THIRD_PARTY_NOTICES.txt")];
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (!file || (await shell.openPath(file)) !== "") {
    await dialog.showMessageBox({ type: "info", message: "The licence notices are generated when the app is built (npm run desktop:notices) and are not in this run." });
  }
}

// Help > Check for Updates: says what it found.
async function checkForUpdatesNow(): Promise<void> {
  if (!updates) {
    await dialog.showMessageBox({ type: "info", message: "Updates are not available in this run.", detail: "Updates are checked only in an installed app." });
    return;
  }
  const state = await updates.check(true);
  if (state.kind === "ready") {
    const choice = await dialog.showMessageBox({ type: "info", message: `Version ${state.version} is ready to install.`, buttons: ["Restart to update", "Later"], defaultId: 0, cancelId: 1 });
    if (choice.response === 0) {
      void updates.restart();
    }
  } else if (state.kind === "manual") {
    const choice = await dialog.showMessageBox({ type: "info", message: `A new version is available: ${state.version}`, detail: "This build cannot update itself. The release page has the download.", buttons: ["Open the release page", "Later"], defaultId: 0, cancelId: 1 });
    if (choice.response === 0) {
      void shell.openExternal(state.url);
    }
  } else if (state.kind === "checking") {
    await dialog.showMessageBox({ type: "info", message: "Already checking for updates." });
  } else if (state.kind === "idle") {
    await dialog.showMessageBox({ type: "info", message: `${PRODUCT} is up to date.`, detail: `Version ${app.getVersion()}` });
  } else if (state.kind === "error") {
    await dialog.showMessageBox({ type: "warning", message: "Could not check for updates.", detail: state.message });
  } else if (state.kind === "downloading") {
    await dialog.showMessageBox({ type: "info", message: `Version ${state.version} is downloading.`, detail: "You will be told when it is ready to install." });
  }
}

// Opens a window on `folder` (a folder, or a .code-workspace file), or brings the one that has it forward.
function openFolder(folder: string | undefined, options: { cascade?: boolean; blank?: boolean; replaces?: BrowserWindow } = {}): AppWindow | undefined {
  if (!services) {
    return undefined;
  }
  const resolved = folder ? path.resolve(folder) : undefined;
  const isWorkspace = Boolean(resolved && isWorkspaceFile(resolved));
  // New Window: a window with no folder that does not reuse the one already open, numbered so each has its own state.
  let blank = 0;
  if (options.blank && !resolved) {
    while (bySlot(`blank:${++blank}`)) {
      // the lowest number not in use
    }
  }
  const existing = blank ? undefined : bySlot(folderSlot(resolved));
  if (existing) {
    existing.show();
    return existing;
  }
  const focused = BrowserWindow.getFocusedWindow() ?? undefined;
  const created = new AppWindow(services, { id: `w${nextWindowId++}`, folder: isWorkspace ? undefined : resolved, workspaceFile: isWorkspace ? resolved : undefined, blank: blank || undefined, cascadeFrom: options.cascade === false ? undefined : focused, replaces: options.replaces });
  // A folder that doesn't exist opens as a window with no folder, so it shares that window's slot.
  const duplicate = bySlot(created.slot);
  if (duplicate) {
    duplicate.show();
    return duplicate;
  }
  windows.set(created.id, created);
  void created
    .start()
    .then(() => {
      if (created.codeWorkspace && !created.untitled) {
        services!.recent.add(created.codeWorkspace, "workspace");
        services!.recentChanged();
      } else if (created.folder && !created.codeWorkspace) {
        services!.recent.add(created.folder);
        services!.recentChanged();
      }
    })
    .catch((error) => {
      process.stderr.write(`Argus Desktop window failed to start: ${error?.stack ?? error}\n`);
      windows.delete(created.id);
    });
  return created;
}

// A folder or .code-workspace file the user picked in `from`: see AppServices.openFrom.
async function openFolderFrom(from: AppWindow, folder: string, options: { newWindow?: boolean }): Promise<void> {
  const resolved = path.resolve(folder);
  const workspace = isWorkspaceFile(resolved);
  const usable = workspace ? fs.existsSync(resolved) && fs.statSync(resolved).isFile() && Boolean(readWorkspaceFile(resolved)) : fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
  if (!usable) {
    const exists = fs.existsSync(resolved);
    // A workspace file that exists but is not valid stays in the list (the user may be mid-edit); a missing one goes.
    if (!exists) {
      services?.recent.remove(resolved);
      services?.recentChanged();
    }
    from.shellEvent("shell.notice", {
      severity: "error",
      message: !exists ? `${resolved} does not exist, so it was taken off the recent list.` : workspace ? `${resolved} is not a workspace file Argus can read (it must be JSON with a "folders" list).` : `${resolved} is not a folder.`
    });
    return;
  }
  const existing = bySlot(folderSlot(resolved));
  let decision = decideOpen({ existing: Boolean(existing), fromHasFolder: from.hasFolders, explicitNew: Boolean(options.newWindow), setting: openSetting(userSetting("argus.desktop.openFolderIn")) });
  if (decision === "ask") {
    const choice = await dialog.showMessageBox(from.window, {
      type: "question",
      message: `Open ${recentName({ kind: workspace ? "workspace" : "folder", path: resolved })}`,
      detail: `This window has ${from.label()} open. Open the new ${workspace ? "workspace" : "folder"} in this window, or in a new one?`,
      buttons: ["This Window", "New Window", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    });
    if (choice.response === 2) {
      return;
    }
    decision = choice.response === 0 ? "current" : "new";
  }
  if (decision === "focus") {
    existing?.show();
  } else if (decision === "new") {
    openFolder(resolved);
  } else {
    // Reuse the window: the same place and size, with the new folder's own tabs and layout.
    if (!(await from.confirmUnsaved())) {
      return;
    }
    const created = openFolder(resolved, { cascade: false, replaces: from.window });
    if (created) {
      await from.closeReplaced(true);
    }
  }
}

// Close Folder: an empty window where this one was.
async function closeFolderOf(from: AppWindow): Promise<void> {
  if (!from.hasFolders) {
    return;
  }
  if (!(await from.confirmUnsaved())) {
    return;
  }
  // The window with no folder is a single one; a second gets its own numbered state.
  const emptyTaken = [...windows.values()].some((window) => window !== from && window.isAlive() && !window.hasFolders);
  const created = openFolder(undefined, { cascade: false, replaces: from.window, blank: emptyTaken });
  if (created) {
    await from.closeReplaced(true);
  }
}

function focusedAppWindow(): AppWindow | undefined {
  const focused = BrowserWindow.getFocusedWindow();
  return focused ? byContents.get(focused.webContents.id) : undefined;
}

function windowRefs() {
  // One entry per folder, so a link into any folder of a workspace goes to that workspace's window.
  return [...windows.values()]
    .filter((window) => window.isAlive())
    .flatMap((window) => (window.folders.length ? window.folders : [undefined]).map((folder) => ({ id: window.id, folder, focused: window.window.isFocused() })));
}

// An argus:// link goes to the window of the folder it names, else the focused window, else a new one.
function routeLinkToWindow(raw: string): void {
  const rewritten = argusLinksIn([raw])[0];
  if (!rewritten) {
    return;
  }
  if (!services) {
    earlyLinks.push(rewritten);
    return;
  }
  const id = routeLink(rewritten, windowRefs());
  const target = [...windows.values()].find((window) => window.id === id) ?? openFolder(undefined);
  target?.deliverLink(rewritten);
}

// A second launch of the app (the single-instance lock): its folders and links come to this process.
function handleSecondInstance(argv: string[], cwd: string): void {
  const options = parseArgs(argv.slice(1), cwd);
  const links = argusLinksIn(argv);
  if (options.folder) {
    openFolder(options.folder);
  } else if (links.length === 0) {
    const any = [...windows.values()].find((window) => window.isAlive());
    any?.show();
  }
  links.forEach(routeLinkToWindow);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv, cwd) => handleSecondInstance(argv, cwd));
  app.on("open-url", (event, url) => {
    event.preventDefault();
    routeLinkToWindow(url);
  });
  void app.whenReady().then(start).catch((error) => {
    process.stderr.write(`Argus Desktop failed to start: ${error?.stack ?? error}\n`);
    app.exit(1);
  });
}

async function start(): Promise<void> {
  const userData = app.getPath("userData");
  // The user's own PATH, so `claude`, `node` and `git` are found when the app was started from the dock or a launcher.
  await applyLoginShellPath(process.env).catch(() => false);

  desktopPackage = readJson<DesktopPackage | undefined>(path.join(extensionRoot, "desktop", "package.desktop.json"), undefined);
  const contributes = readContributes();
  const defaults = desktopDefaults(desktopPackage, process.platform);
  const userSettingsFile = path.join(userData, "settings.json");
  // First run: no settings file yet. Decided before any window can create it.
  const firstRun = !fs.existsSync(userSettingsFile);
  const globalState = new StateFile(path.join(userData, "globalState.json"));
  const hub = new HostHub();
  const recent = new RecentFolders(path.join(userData, "recentFolders.json"));
  const settingsForRead = new SettingsStore(userSettingsFile);
  userSetting = (key) => {
    const user = settingsForRead.readUser()[key];
    return user !== undefined ? user : defaults[key];
  };
  closeToTray = () => {
    const user = settingsForRead.readUser()["argus.desktop.closeToTray"];
    return typeof user === "boolean" ? user : defaults["argus.desktop.closeToTray"] === true;
  };

  services = {
    productName: PRODUCT,
    userData,
    extensionRoot,
    contributes,
    keybindings: resolveKeybindings(contributes.keybindings, process.platform),
    closeToTray: () => closeToTray(),
    hub,
    globalState,
    secrets: new SecretStore(path.join(userData, "secrets.json"), {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (buffer) => safeStorage.decryptString(buffer)
    }),
    bounds: new BoundsStore(path.join(userData, "windowBounds.json")),
    recent,
    userSettingsFile,
    theme,
    themeChanged: (preview) => {
      previewTheme = preview;
      const before = shownTheme;
      applyNativeTheme();
      const next = theme();
      if (next !== before) {
        windows.forEach((window) => window.themeChanged(next));
      }
    },
    isQuitting: () => quitting,
    visibleCount: () => [...windows.values()].filter((window) => window.isAlive() && window.window.isVisible()).length,
    openFolder: (folder) => void openFolder(folder),
    openFrom: openFolderFrom,
    closeFolder: closeFolderOf,
    windowForWorkspace: (file, except) => [...windows.values()].find((window) => window !== except && window.isAlive() && window.codeWorkspace && folderKey(window.codeWorkspace) === folderKey(file)),
    recentChanged: () => {
      const entries = recent.entries();
      windows.forEach((window) => window.isAlive() && window.recentChanged(entries));
      refreshMenu();
    },
    panel: (id) => {
      for (const window of windows.values()) {
        const entry = window.panels.get(id);
        if (entry) {
          return entry;
        }
      }
      return undefined;
    },
    statusChanged: () => refreshTray(),
    attach: (window) => void byContents.set(window.webContentsId, window),
    closed: (window) => {
      const done = window.shutdown().finally(() => closing.delete(done));
      closing.add(done);
      byContents.forEach((value, key) => value === window && byContents.delete(key));
      windows.delete(window.id);
      refreshTray();
    },
    platform: process.platform
  };

  registerProtocols(session.defaultSession, { shellDir: path.join(__dirname, "shell"), panel: (id) => services!.panel(id), theme });

  // Registered with the OS only in an installed app (and never with ARGUS_DESKTOP_NO_OS_INTEGRATION=1): a development
  // or test run must not take over argus:// links.
  if (osIntegrationAllowed(app.isPackaged)) {
    app.setAsDefaultProtocolClient(ARGUS_SCHEME);
  }

  refreshMenu = () => {
    const recents = recent.entries();
    // From the window that has the focus (it is reused when it has no folder); with none, a new window.
    const openDialog = async () => {
      const from = focusedAppWindow();
      if (from) {
        await from.pickFolder(false);
        return;
      }
      const result = await dialog.showOpenDialog({ properties: ["openDirectory"], title: "Open Folder" });
      if (!result.canceled && result.filePaths[0]) {
        openFolder(result.filePaths[0]);
      }
    };
    const openRecent = (file: string) => {
      const from = focusedAppWindow();
      void (from ? openFolderFrom(from, file, {}) : Promise.resolve(void openFolder(file)));
    };
    const focusedWindow = focusedAppWindow();
    const hasFolder = Boolean(focusedWindow?.hasFolders);
    const openWorkspaceDialog = async () => {
      const from = focusedAppWindow();
      if (from) {
        await from.pickWorkspace(false);
        return;
      }
      const result = await dialog.showOpenDialog({ properties: ["openFile"], title: "Open Workspace from File", filters: [{ name: "Workspace", extensions: ["code-workspace"] }] });
      if (!result.canceled && result.filePaths[0]) {
        openFolder(result.filePaths[0]);
      }
    };
    // Electron's default menu has Reload (which would empty the window: the extension host still owns the panels) and
    // Close Window (Ctrl+W, which closes a tab here). Keep what text editing, windows and folders need.
    const file: Electron.MenuItemConstructorOptions = {
      label: "File",
      submenu: [
        { label: "New Window", click: () => void openFolder(undefined, { blank: true }) },
        // The page owns the shortcut (it is in the keybindings), so the menu only shows it.
        { label: "Go to File...", accelerator: "CmdOrCtrl+P", registerAccelerator: false, enabled: Boolean(focusedWindow), click: () => focusedAppWindow()?.shellEvent("shell.action", { action: "argus.desktop.quickOpen" }) },
        { label: "Open Folder...", accelerator: "CmdOrCtrl+Shift+O", click: () => void openDialog() },
        { label: "Open Workspace from File...", click: () => void openWorkspaceDialog() },
        {
          label: "Open Recent",
          submenu: recents.length
            ? [...recents.map((entry) => ({ label: entry.kind === "workspace" ? `${entry.path} (Workspace)` : entry.path, click: () => openRecent(entry.path) })), { type: "separator" as const }, { label: "Clear Recently Opened", click: () => void clearRecent() }]
            : [{ label: "No recent folders", enabled: false }]
        },
        { type: "separator" },
        { label: "Add Folder to Workspace...", enabled: Boolean(focusedWindow), click: () => void focusedAppWindow()?.addFolderDialog() },
        { label: "Save Workspace As...", enabled: hasFolder, click: () => void focusedAppWindow()?.saveWorkspaceAs() },
        { type: "separator" },
        { label: focusedWindow?.codeWorkspace ? "Close Workspace" : "Close Folder", enabled: hasFolder, click: () => { const from = focusedAppWindow(); if (from) void closeFolderOf(from); } },
        { type: "separator" },
        { label: "Close Window", accelerator: "CmdOrCtrl+Shift+W", click: () => BrowserWindow.getFocusedWindow()?.close() },
        ...(process.platform === "darwin" ? [] : [{ role: "quit" } as Electron.MenuItemConstructorOptions])
      ]
    };
    // The page owns these shortcuts (they are in the keybindings), so the menu entries only show them.
    const action = (name: string) => () => focusedAppWindow()?.shellEvent("shell.action", { action: name });
    const view: Electron.MenuItemConstructorOptions = {
      label: "View",
      submenu: [
        { label: "Command Palette...", accelerator: "CmdOrCtrl+Shift+P", registerAccelerator: false, enabled: Boolean(focusedWindow), click: action("argus.shell.commandPalette") },
        { type: "separator" },
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", registerAccelerator: false, enabled: Boolean(focusedWindow), click: action("argus.shell.toggleSidebar") },
        { label: "Terminal", accelerator: "Ctrl+`", registerAccelerator: false, enabled: Boolean(focusedWindow), click: action("argus.desktop.toggleTerminal") },
        { label: "Maximize Terminal Panel", enabled: Boolean(focusedWindow), click: action("argus.desktop.maximizeTerminal") }
      ]
    };
    const terminal: Electron.MenuItemConstructorOptions = {
      label: "Terminal",
      submenu: [
        { label: "New Terminal", accelerator: "Ctrl+Shift+`", registerAccelerator: false, enabled: Boolean(focusedWindow), click: action("argus.desktop.newTerminal") },
        { label: "Clear Terminal", enabled: Boolean(focusedWindow), click: action("argus.desktop.clearTerminal") },
        { label: "Kill Terminal", enabled: Boolean(focusedWindow), click: action("argus.desktop.killTerminal") }
      ]
    };
    const showAbout = () => {
      const fields = readPackageFields();
      const { message, detail } = aboutText({ productName: PRODUCT, version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, homepage: fields.homepage, issues: fields.issues });
      const options = { type: "info" as const, title: `About ${PRODUCT}`, message, detail, buttons: ["OK", "Third-Party Licences", ...(fields.homepage ? ["Website"] : [])], defaultId: 0, cancelId: 0, noLink: true };
      const focused = BrowserWindow.getFocusedWindow();
      void (focused ? dialog.showMessageBox(focused, options) : dialog.showMessageBox(options)).then(({ response }) => {
        if (response === 1) {
          void openNotices();
        } else if (response === 2 && fields.homepage) {
          void shell.openExternal(fields.homepage);
        }
      });
    };
    // Exposed to tests, which cannot click a native menu.
    (globalThis as Record<string, unknown>).__argusDesktopAbout = showAbout;
    const links = readPackageFields();
    // Exposed to tests, which cannot click a native menu.
    (globalThis as Record<string, unknown>).__argusDesktopMenu = (label: string) => Menu.getApplicationMenu()?.items.find((item) => item.label === label)?.submenu?.items.map((item) => item.label) ?? [];
    const help: Electron.MenuItemConstructorOptions = {
      label: "Help",
      role: "help",
      submenu: [
        { label: "Welcome", click: () => focusedAppWindow()?.shellEvent("shell.action", { action: "argus.shell.showWelcome" }) },
        { type: "separator" as const },
        ...(links.homepage ? [{ label: "Argus on GitHub", click: () => void shell.openExternal(links.homepage!) }] : []),
        ...(links.issues ? [{ label: "Report a Problem", click: () => void shell.openExternal(links.issues!) }] : []),
        ...(osIntegrationAllowed(app.isPackaged) || feedOverride(app.isPackaged)
          ? [
              { label: "Check for Updates...", click: () => void checkForUpdatesNow() } as Electron.MenuItemConstructorOptions,
              ...(updateLabel() ? [{ label: updateLabel()!, click: () => void updates?.restart() } as Electron.MenuItemConstructorOptions] : [])
            ]
          : []),
        { label: "Third-Party Licences", click: () => void openNotices() },
        ...(process.platform === "darwin" ? [] : [{ type: "separator" } as Electron.MenuItemConstructorOptions, { label: `About ${PRODUCT}`, click: showAbout }])
      ]
    };
    // The macOS app menu is the default one with its About item replaced by ours.
    const appMenu: Electron.MenuItemConstructorOptions = {
      label: PRODUCT,
      submenu: [{ label: `About ${PRODUCT}`, click: showAbout }, ...(updateLabel() ? [{ label: updateLabel()!, click: () => void updates?.restart() } as Electron.MenuItemConstructorOptions] : []), { type: "separator" }, { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }]
    };
    const editMenu: Electron.MenuItemConstructorOptions = { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] };
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [appMenu] : []),
      file,
      editMenu,
      view,
      terminal,
      ...(app.isPackaged ? [] : [{ label: "Developer", submenu: [{ role: "toggleDevTools" }] } as Electron.MenuItemConstructorOptions]),
      help
    ]));
  };
  refreshMenu();
  const clearRecent = async () => {
    recent.clear();
    services?.recentChanged();
  };

  // Close Folder is greyed out in a window that has none.
  app.on("browser-window-focus", () => refreshMenu());
  applyNativeTheme();
  // The OS switched between dark and light (or a named theme just set it).
  nativeTheme.on("updated", () => {
    if (!theme().name) {
      shownTheme = undefined;
    }
    windows.forEach((window) => window.themeChanged(theme()));
  });

  // The tray: Show, how many sessions need you (across windows), Quit.
  const total = () => attentionCount([...windows.values()].flatMap((window) => [...window.statusItems.values()]));
  const showAll = () => windows.forEach((window) => window.show());
  refreshTray = () => {
    if (!tray || tray.isDestroyed()) {
      return;
    }
    const count = total();
    tray.setToolTip(trayTooltip(count, PRODUCT));
    tray.setContextMenu(
      Menu.buildFromTemplate(trayMenu(count, updateLabel()).map((item) => ({ label: item.label, type: item.type, enabled: item.enabled, click: item.action === "show" ? showAll : item.action === "quit" ? () => app.quit() : item.action === "update" ? () => void updates?.restart() : undefined })))
    );
  };
  const iconFile = path.join(extensionRoot, "media", "icon.png");
  if (fs.existsSync(iconFile)) {
    try {
      tray = new Tray(nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16 }));
      tray.on("click", showAll);
      refreshTray();
    } catch (error) {
      process.stderr.write(`No tray icon: ${(error as Error).message}\n`);
    }
  }
  app.once("will-quit", () => {
    tray?.destroy();
    updates?.stop();
  });

  ipcMain.on(SHELL_CHANNEL, (event, message) => byContents.get(event.sender.id)?.onShellMessage(message));

  // What tests read through the main process (app.evaluate cannot see module scope).
  const hooks = globalThis as Record<string, unknown>;
  hooks.__argusDesktopTray = () => ({ count: total(), exists: Boolean(tray && !tray.isDestroyed()), tooltip: trayTooltip(total(), PRODUCT), closeToTray: closeToTray() });
  hooks.__argusDesktopWindows = () => [...windows.values()].filter((window) => window.isAlive()).map((window) => ({ id: window.id, folder: window.folder ?? null, folders: window.folders, workspace: window.codeWorkspace ?? null, untitled: window.untitled, visible: window.window.isVisible() }));
  hooks.__argusDesktopNewWindow = () => void openFolder(undefined, { blank: true }); // File > New Window
  // Which window a link would go to, without delivering it (delivering one starts a chat).
  hooks.__argusDesktopRouteLink = (link: string) => {
    const id = routeLink(argusLinksIn([link])[0] ?? "", windowRefs());
    const target = [...windows.values()].find((window) => window.id === id);
    return target ? { id: target.id, folder: target.folder ?? null } : null;
  };

  // The first window: the folder on the command line (or none), then links that arrived early.
  const options = parseArgs(process.argv.slice(1));
  const first = openFolder(options.folder, { cascade: false });
  argusLinksIn(process.argv.slice(1)).forEach(routeLinkToWindow);
  earlyLinks.splice(0).forEach(routeLinkToWindow);
  void startUpdates(settingsForRead, defaults[UPDATE_SETTING] !== false).catch((error) => process.stderr.write(`Argus Desktop updates did not start: ${error?.stack ?? error}
`));
  if (first && firstRun && globalState.all()[IMPORT_ANSWER_KEY] === undefined) {
    first.onShellReady(() => void offerSettingsImport(first));
  }
}

// Once, on the first run: copy the argus.* settings from VS Code's user settings.json.
async function offerSettingsImport(window: AppWindow): Promise<void> {
  const svc = services;
  if (!svc) {
    return;
  }
  const texts = vscodeSettingsPaths({ platform: process.platform, home: os.homedir(), appData: process.env.APPDATA, xdgConfigHome: process.env.XDG_CONFIG_HOME })
    .map((file) => {
      try {
        return fs.readFileSync(file, "utf8");
      } catch {
        return undefined;
      }
    })
    .filter((text): text is string => text !== undefined);
  const values = mergeImports(texts);
  const keys = Object.keys(values);
  if (keys.length === 0) {
    return;
  }
  const handle = await window.askShell<number | undefined>("ui.showMessage", {
    severity: "info",
    message: `Found ${keys.length} Argus setting${keys.length === 1 ? "" : "s"} in VS Code. Copy them into Argus Desktop?`,
    modal: false,
    items: [
      { handle: 1, title: "Import" },
      { handle: 2, title: "No thanks" }
    ]
  });
  if (handle === undefined) {
    // Dismissed: ask again next time.
    return;
  }
  svc.globalState.update(IMPORT_ANSWER_KEY, handle === 1 ? "imported" : "declined");
  if (handle === 1) {
    const store = new SettingsStore(svc.userSettingsFile);
    for (const [key, value] of Object.entries(values)) {
      await store.update("user", key, value);
    }
    window.appLog(`Imported ${keys.length} setting(s) from VS Code.\n`);
    svc.hub.settingsChanged("app", "user");
  }
  svc.hub.stateChanged("app", "global", IMPORT_ANSWER_KEY, handle === 1 ? "imported" : "declined");
}

let confirmingQuit = false;
app.on("before-quit", (event) => {
  if (quitting) {
    return;
  }
  const live = [...windows.values()];
  if (live.length === 0 && closing.size === 0) {
    quitting = true;
    return;
  }
  event.preventDefault();
  if (confirmingQuit) {
    return;
  }
  confirmingQuit = true;
  void (async () => {
    // Unsaved editor tabs: each window asks (Save All / Don't Save / Cancel); Cancel keeps the app running.
    for (const window of live) {
      if (window.isAlive() && !(await window.confirmUnsaved())) {
        confirmingQuit = false;
        return;
      }
    }
    quitting = true;
    // Let every extension host dispose itself (each saves its layout first), then stop them; never wait more than 3s.
    await Promise.all([...live.map((window) => window.shutdown()), ...closing]).catch(() => {});
    app.quit();
  })();
});
app.on("window-all-closed", () => app.quit());
