// The update flow of Argus Desktop, without Electron: the updater (electron-updater), the UI and the daemon are
// injected. See DEVELOPING.md, "Auto-update".
import { askText, installPlan, isNewerVersion, releasePageUrl } from "./policy.ts";
import type { DaemonStatus } from "./policy.ts";

// The part of electron-updater's AppUpdater that this uses.
export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  on(event: "update-available" | "update-downloaded" | "update-not-available" | "error", listener: (arg: never) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "downloading"; version: string }
  | { kind: "ready"; version: string }
  // Updates cannot be installed here (an unsigned Mac build): a new version exists, the release page has it.
  | { kind: "manual"; version: string; url: string }
  | { kind: "error"; message: string };

export interface ToastButton {
  handle: number;
  title: string;
}

export interface UpdateUi {
  // A message in a window with buttons; resolves with the chosen handle (undefined when dismissed).
  toast(message: string, buttons: ToastButton[]): Promise<number | undefined>;
  // A modal question; resolves with the index of the chosen button, or undefined when cancelled.
  ask(message: string, detail: string, buttons: string[]): Promise<number | undefined>;
  openExternal(url: string): void;
  // The menu and the tray show a "Restart to update" item for this state.
  stateChanged(state: UpdateState): void;
  log(line: string): void;
}

export interface UpdateDeps {
  updater: UpdaterLike;
  currentVersion: string;
  platform: string;
  // Re-read before every check: argus.desktop.updates.auto.
  autoEnabled(): boolean;
  // Mac only: has the app a Developer ID signature.
  isSigned(): Promise<boolean>;
  daemonStatus(): Promise<DaemonStatus>;
  ui: UpdateUi;
  // Run instead of quitAndInstall (the test run); undefined installs for real.
  recordInstall?: () => void;
  // Runs the app's own quit checks (unsaved editor tabs, window shutdown) before the installer starts, because on
  // Windows quitAndInstall spawns the installer first and the installer then kills the app. False = the user
  // cancelled: nothing is installed and Restart to update stays usable.
  prepareQuit?: () => Promise<boolean>;
  // prepareQuit has shut the windows down, then the install failed (a cancelled or failed pkexec/dpkg step on Linux
  // makes quitAndInstall emit "error" and return without quitting). The app is left without extension hosts, so
  // this should restart it.
  installFailed?: (message: string) => void;
  // The name shown in messages (defined in desktop/electron-builder.yml).
  productName?: string;
  initialDelayMs?: number;
  intervalMs?: number;
  idlePollMs?: number;
}

const RESTART = 1;
const LATER = 2;
const OPEN_PAGE = 3;
const HOURS = 3_600_000;

export class UpdateController {
  state: UpdateState = { kind: "idle" };
  private timers: NodeJS.Timeout[] = [];
  private idleTimer: NodeJS.Timeout | undefined;
  private checking = false;
  private manualCheck = false;
  private selfUpdate = true;
  private stopped = false;
  private announced: string | undefined;

  private readonly deps: UpdateDeps;

  private get product(): string {
    return this.deps.productName ?? "Argus Desktop";
  }

  constructor(deps: UpdateDeps) {
    this.deps = deps;
  }

  // Wires the updater and schedules the checks: one after a delay, then every few hours.
  async start(): Promise<void> {
    const { updater, platform } = this.deps;
    this.selfUpdate = platform !== "darwin" || (await this.deps.isSigned().catch(() => false));
    // Downloaded in the background, installed only when the user says so (or on quit, which is the updater's own and
    // is skipped when chats are busy: autoInstallOnAppQuit is off, the install goes through restart()).
    updater.autoDownload = this.selfUpdate;
    updater.autoInstallOnAppQuit = false;
    updater.on("update-available", ((info: { version: string }) => this.onAvailable(info.version, this.manualCheck)) as never);
    updater.on("update-downloaded", ((info: { version: string }) => this.onDownloaded(info.version)) as never);
    updater.on("update-not-available", (() => this.set(this.state.kind === "checking" ? { kind: "idle" } : this.state)) as never);
    updater.on("error", ((error: Error) => this.onError(error)) as never);
    const first = setTimeout(() => void this.check(false), this.deps.initialDelayMs ?? 60_000);
    const every = setInterval(() => void this.check(false), this.deps.intervalMs ?? 4 * HOURS);
    first.unref?.();
    every.unref?.();
    this.timers.push(first, every);
  }

  stop(): void {
    this.stopped = true;
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers = [];
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  // manual: the user asked (the menu), so the setting does not stop it and "no update" is answered.
  async check(manual: boolean): Promise<UpdateState> {
    if (this.stopped || this.checking || (!manual && !this.deps.autoEnabled()) || this.state.kind === "ready" || this.state.kind === "downloading") {
      return this.state;
    }
    this.checking = true;
    this.manualCheck = manual;
    const before = this.state;
    this.set({ kind: "checking" });
    try {
      await this.deps.updater.checkForUpdates();
    } catch (error) {
      this.onError(error as Error);
    } finally {
      this.checking = false;
      this.manualCheck = false;
    }
    if (this.state.kind === "checking" || (before.kind === "manual" && this.state.kind === "error" && !manual)) {
      // A failed background check must not forget a version already found (the menu and tray item stay).
      this.set(before.kind === "manual" ? before : { kind: "idle" });
    }
    return this.state;
  }

  private onAvailable(version: string, manual = false): void {
    if (!isNewerVersion(version, this.deps.currentVersion)) {
      return;
    }
    if (this.selfUpdate) {
      this.set({ kind: "downloading", version });
      return;
    }
    const url = releasePageUrl(version);
    this.set({ kind: "manual", version, url });
    // Every check finds it again: say it once per version.
    if (this.announced === version) {
      return;
    }
    this.announced = version;
    // A manual check shows its own dialog with the same choices: no second prompt.
    if (manual) {
      return;
    }
    void this.deps.ui.toast(`A new version of ${this.product} is available: ${version}`, [{ handle: OPEN_PAGE, title: "Open the release page" }, { handle: LATER, title: "Later" }]).then((choice) => {
      if (choice === OPEN_PAGE) {
        this.deps.ui.openExternal(url);
      }
    });
  }

  private onDownloaded(version: string): void {
    this.set({ kind: "ready", version });
    void this.deps.ui.toast(`${this.product} ${version} is ready \u2014 Restart to update`, [{ handle: RESTART, title: "Restart to update" }, { handle: LATER, title: "Later" }]).then((choice) => {
      if (choice === RESTART) {
        void this.restart();
      }
    });
  }

  private installing = false;

  private onError(error: Error): void {
    this.deps.ui.log(`update check failed: ${error?.message ?? error}`);
    if (this.installing) {
      this.installing = false;
      this.deps.installFailed?.(error?.message ?? String(error));
      return;
    }
    // A failed background check is not shown to the user; the next one tries again.
    // A failed download is an error too, so the next check starts again instead of waiting for a download that is gone.
    this.set(this.state.kind === "checking" || this.state.kind === "downloading" ? { kind: "error", message: error?.message ?? String(error) } : this.state);
  }

  private set(state: UpdateState): void {
    this.state = state;
    this.deps.ui.stateChanged(state);
  }

  // "Restart to update": installs now, or asks first when chats are working.
  async restart(): Promise<void> {
    if (this.state.kind === "manual") {
      this.deps.ui.openExternal(this.state.url);
      return;
    }
    if (this.state.kind !== "ready") {
      return;
    }
    const plan = installPlan(await this.deps.daemonStatus());
    if (plan.kind === "install") {
      await this.install();
      return;
    }
    const { message, detail } = askText(plan);
    // Waiting for idle only makes sense when the daemon can tell us when that is.
    const canWait = plan.reason === "busy";
    const buttons = canWait ? ["Install when chats are idle", "Install now", "Cancel"] : ["Install now", "Cancel"];
    const choice = await this.deps.ui.ask(message, detail, buttons);
    if (choice === undefined || buttons[choice] === "Cancel") {
      return;
    }
    if (buttons[choice] === "Install now") {
      await this.install();
    } else {
      this.waitForIdle();
    }
  }

  // Polls the daemon until no chat is busy, then installs. A daemon that stops answering counts as no chats.
  private waitForIdle(): void {
    clearTimeout(this.idleTimer);
    const poll = async () => {
      if (this.stopped) {
        return;
      }
      const plan = installPlan(await this.deps.daemonStatus());
      // "unknown" (an old daemon) cannot become idle by waiting: ask once more rather than loop for ever.
      if (plan.kind === "install" || plan.reason !== "busy") {
        await this.install();
        return;
      }
      this.idleTimer = setTimeout(() => void poll(), this.deps.idlePollMs ?? 10_000);
    };
    void poll();
  }

  private async install(): Promise<void> {
    if (this.deps.prepareQuit && !(await this.deps.prepareQuit())) {
      this.deps.ui.log("install cancelled: unsaved changes kept");
      return;
    }
    this.deps.ui.log(`installing ${this.state.kind === "ready" ? this.state.version : "update"}`);
    if (this.deps.recordInstall) {
      this.deps.recordInstall();
      return;
    }
    this.installing = true;
    try {
      this.deps.updater.quitAndInstall(false, true);
    } catch (error) {
      this.installing = false;
      this.deps.installFailed?.(error instanceof Error ? error.message : String(error));
    }
  }
}
