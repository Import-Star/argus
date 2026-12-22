import * as vscode from "vscode";
import { createApi, SessionChipsRegistry } from "./api";
import { ChatDetailsRegistry } from "./services/chatDetails";
import { ChatExtensionRegistry } from "./services/chatExtensions";
import { ChatLoader } from "./chat/loader";
import { registerDiffReview } from "./diffReview";
import { AttentionNotifier } from "./providers/AttentionNotifier";
import { PrActivityWatcher } from "./services/PrActivityWatcher";
import { AttentionStatusBar } from "./providers/AttentionStatusBar";
import { ControlCenter } from "./providers/ControlCenter";
import { SessionTreeProvider } from "./providers/SessionTreeProvider";
import { createPluginsTab } from "./providers/PluginsTab";
import { createProjectsTab } from "./providers/ProjectsTab";
import { createSessionsTab } from "./providers/SessionsTab";
import { createSettingsTab } from "./providers/SettingsTab";
import { ComposeMonitor } from "./services/ComposeMonitor";
import { ArchiveCleanupRegistry, archiveWithCleanup, deleteWorktree } from "./services/archiveSession";
import { GhPrSyncService } from "./services/GhPrSyncService";
import { getDesktopHost } from "./desktopHost";
import { findNode, hostIdFor, installHooks, registerHost, removeHooks } from "./services/HookInstaller";
import { TrackingMonitor } from "./services/TrackingMonitor";
import { KeepAwake } from "./services/KeepAwake";
import { chooseKeepAwakeMode } from "./services/keepAwakeMode";
import { registerClaudeSetup } from "./services/claudeSetup";
import { findChats, readChat, writeChats } from "./services/importChats";
import { registerProjectCommands } from "./services/projectCommands";
import { newChat, openSession, openWorktree, routeChatsTo, routeCloseTo } from "./services/openSession";
import { PluginHost, PLUGINS_DIR } from "./services/PluginHost";
import { renameSessionPrompt, SessionStore, SESSIONS_DIR } from "./services/SessionStore";
import { SearchRegistry } from "./services/search";
import { UsageStatusBar } from "./providers/UsageStatusBar";
import { WelcomePanel } from "./providers/WelcomePanel";
import { WhatsNewPanel } from "./providers/WhatsNewPanel";
import { UsageService } from "./services/UsageService";
import { flushTelemetry, registerCommand, startTelemetry } from "./services/telemetry";
import { ArgusApi, SessionCard, SessionRecord } from "./types";
import * as os from "os";
import * as path from "path";

type TreeNode = { kind: "session"; card: SessionCard } | { kind: "group" } | SessionCard;

function cardOf(arg: unknown): SessionCard | undefined {
  const node = arg as TreeNode | undefined;
  if (!node) {
    return undefined;
  }
  if ("kind" in node) {
    return node.kind === "session" ? node.card : undefined;
  }
  return node;
}

export function activate(context: vscode.ExtensionContext): ArgusApi {
  // First: What's New replaces the version it saw last when it opens, further down.
  startTelemetry(context, WhatsNewPanel.previousVersion(context));
  // Set only when running inside Argus Desktop (see desktopHost.ts).
  const desktop = getDesktopHost();
  // Lets uninstall in another Argus app (or this one) know the Claude Code hooks are still in use.
  // Skipped in a development host (F5): its extensionPath is a source checkout that never goes away, so it would
  // count as a live host forever and keep the hooks installed after the real uninstall.
  try {
    if (context.extensionMode === vscode.ExtensionMode.Production) {
      registerHost({ id: desktop?.hostId ?? hostIdFor(context.extensionPath), label: desktop?.hostLabel ?? vscode.env.appName, version: String(context.extension.packageJSON.version), installPath: context.extensionPath });
    }
  } catch {
    // A read-only home mustn't stop Argus loading.
  }
  const prSync = new GhPrSyncService();
  const sessions = new SessionStore(prSync);
  const search = new SearchRegistry(
    {
      getCards: () => sessions.getCards(),
      searchTranscripts: (query) => sessions.searchTranscripts(query),
      open: (sessionId) => {
        sessions.markRead(sessionId);
        return openSession(sessionId);
      }
    },
    (message) => void vscode.window.showErrorMessage(message)
  );
  const compose = new ComposeMonitor(sessions);
  const controlCenter = new ControlCenter(context, search);
  context.subscriptions.push(controlCenter.registerSerializer());
  const chips = new SessionChipsRegistry();
  const archiveCleanup = new ArchiveCleanupRegistry();
  const chatDetails = new ChatDetailsRegistry();
  const chatExtensions = new ChatExtensionRegistry();

  const api = createApi({ sessions, prSync, controlCenter, chips, archiveCleanup, chatDetails, chatExtensions, search });

  // Plan usage reads Claude Code's local sign-in. On by default; argus.usage.enabled turns it off without a reload.
  let usage: { service: UsageService; bar: UsageStatusBar; listener: vscode.Disposable } | undefined;
  const usageChanged = new vscode.EventEmitter<void>();

  const chat = new ChatLoader(context, {
    daemonLaunch: desktop?.daemonLaunch,
    pickFolder: desktop?.pickFolder,
    getCards: () => sessions.getCards(),
    onDidChangeCards: sessions.onDidChange,
    markRead: (sessionId) => sessions.markRead(sessionId),
    getGroupOf: () => sessions.getGroupOf(),
    addToGroup: (newSessionId, existingSessionId) => sessions.addToGroup(newSessionId, existingSessionId),
    removeFromGroup: (sessionId) => sessions.removeFromGroup(sessionId),
    setLiveChats: (provider) => sessions.setLiveChats(provider),
    archive: (sessionId) => archiveWithCleanup(sessions, archiveCleanup, sessionId),
    openWorktree,
    deleteWorktree: (folder) => deleteWorktree(sessions, folder),
    rename: (sessionId) => renameSessionPrompt(sessions, sessionId),
    pluginSections: (card) => chatDetails.sectionsFor(card),
    pluginAction: (sessionId, key, itemId, value) => chatDetails.action(sessionId, key, itemId, value),
    onDidChangePluginSections: (listener) => chatDetails.onDidChange(listener),
    projectOverview: (sessionId) => projectsTab.overviewFor(sessionId),
    onDidChangeProjectOverview: (listener) => projectsTab.onDidChangeOverview(listener),
    setThreadArchived: (sessionId, archived) => projectsTab.setThreadArchived(sessionId, archived),
    projectAction: (action) => projectsTab.act(action),
    composeProjects: (record) => compose.forSession(record),
    onDidChangeCompose: compose.onDidChange,
    chatExtensions,
    planUsage: () => (usage ? usage.service.planUsage() : null),
    onDidChangePlanUsage: usageChanged.event,
    signedIn: () => void usage?.service.refresh(),
    search
  });
  registerDiffReview(context, chat);
  const tracking = new TrackingMonitor(context);
  context.subscriptions.push(tracking);
  const projectsTab = createProjectsTab(context.extensionUri, sessions, archiveCleanup, chips, chat);
  const sessionsTab = createSessionsTab(context.extensionUri, sessions, chips, archiveCleanup, chat, tracking, projectsTab.projectOf, projectsTab.boardCards);
  const sessionsTabHandle = api.registerTab(sessionsTab.tab);
  sessionsTab.attach(sessionsTabHandle);

  let projectsTabHandle: ReturnType<typeof api.registerTab> | undefined;
  const applyProjectsSetting = () => {
    const on = vscode.workspace.getConfiguration("argus").get("projects.enabled", false);
    if (on && !projectsTabHandle) {
      projectsTabHandle = api.registerTab(projectsTab.tab);
      projectsTab.attach(projectsTabHandle);
    } else if (!on) {
      projectsTabHandle?.dispose();
      projectsTabHandle = undefined;
    }
  };
  applyProjectsSetting();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("argus.projects.enabled") && applyProjectsSetting()),
    { dispose: () => projectsTabHandle?.dispose() },
    ...projectsTab.disposables
  );

  const settingsTab = createSettingsTab(context);
  const settingsTabHandle = api.registerTab(settingsTab.tab);
  settingsTab.attach(settingsTabHandle);
  context.subscriptions.push(settingsTabHandle, ...settingsTab.disposables);

  const tree = new SessionTreeProvider(sessions, tracking, compose);
  const treeView = vscode.window.createTreeView("argusSessions", { treeDataProvider: tree });
  tree.attach(treeView);
  const status = new AttentionStatusBar(sessions);
  context.subscriptions.push(new AttentionNotifier(sessions, (sessionId) => chat.host?.isViewing(sessionId) ?? false, (sessionId) => chat.host?.isPromptOnScreen(sessionId) ?? false));
  context.subscriptions.push(new PrActivityWatcher(sessions, prSync, () => chat.host));

  context.subscriptions.push(sessions, compose, controlCenter, treeView, tree, status, sessionsTabHandle, ...sessionsTab.disposables);
  context.subscriptions.push(new KeepAwake(sessions));

  const register = (command: string, handler: (...args: unknown[]) => unknown) =>
    context.subscriptions.push(registerCommand(command, handler));

  const applyUsageSetting = () => {
    const config = vscode.workspace.getConfiguration("argus.usage");
    if (config.get<boolean>("enabled", true) && !usage) {
      const service = new UsageService(Math.max(1, config.get<number>("refreshMinutes", 5)) * 60_000);
      usage = { service, bar: new UsageStatusBar(service), listener: service.onDidChange(() => usageChanged.fire()) };
    } else if (!config.get<boolean>("enabled", true) && usage) {
      usage.listener.dispose();
      usage.bar.dispose();
      usage.service.dispose();
      usage = undefined;
      usageChanged.fire();
    }
  };
  applyUsageSetting();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("argus.usage.enabled")) {
        applyUsageSetting();
      }
    }),
    usageChanged,
    { dispose: () => { usage?.listener.dispose(); usage?.bar.dispose(); usage?.service.dispose(); } }
  );
  register("argus.usage.show", async () => {
    if (usage) {
      usage.bar.show();
      return;
    }
    const choice = await vscode.window.showInformationMessage(
      "Argus: Claude plan usage is off. It reads the Claude Code sign-in on this machine and calls Anthropic's usage endpoint.",
      "Turn On"
    );
    if (choice) {
      await vscode.workspace.getConfiguration("argus.usage").update("enabled", true, vscode.ConfigurationTarget.Global);
    }
  });
  register("argus.usage.refresh", () => usage?.service.refresh());

  context.subscriptions.push(
    chat,
    chat.onDidChange((host) => {
      routeChatsTo(host && ((sessionId, prompt, column, options, draft) => host.open(sessionId, prompt, column, options, draft)));
      routeCloseTo(host && ((sessionId) => host.closeSession(sessionId)));
      sessions.setViewing(host && ((sessionId) => host.isViewing(sessionId)));
    }),
    { dispose: () => { routeChatsTo(undefined); routeCloseTo(undefined); } }
  );
  registerClaudeSetup(context);
  chat.apply();
  register("argus.chat.new", () => chat.host?.open());
  registerProjectCommands(context, chat, sessions);
  register("argus.chat.openGrid", () => chat.host?.openGrid());
  register("argus.chat.copyLink", (context) => vscode.env.clipboard.writeText((context as { url: string }).url));
  register("argus.chat.copyLinkText", (context) => vscode.env.clipboard.writeText((context as { text: string }).text));
  context.subscriptions.push(vscode.window.registerUriHandler({
    handleUri: (uri) => {
      if (uri.path !== "/new-agent") {
        return;
      }
      const params = new URLSearchParams(uri.query);
      void chat.host?.open(undefined, params.get("prompt") ?? undefined, undefined, { cwd: params.get("cwd") ?? undefined });
    }
  }));

  register("argus.openControlCenter", (tabId?: unknown) => api.openControlCenter(typeof tabId === "string" ? tabId : undefined));
  register("argus.openSettings", () => api.openControlCenter("settings"));
  register("argus.chat.signIn", () => chat.host?.signIn());
  register("argus.search", () => (chat.host?.showSearch() ? undefined : controlCenter.showSearch()));
  register("argus.keepAwake.choose", chooseKeepAwakeMode);
  register("argus.sessions.newChat", () => newChat());
  register("argus.sessions.refresh", () => vscode.window.withProgress({ location: { viewId: "argusSessions" } }, () => sessions.refreshPrs(true)));
  register("argus.sessions.open", async (arg) => {
    const card = cardOf(arg);
    if (card) {
      sessions.markRead(card.record.sessionId);
      await openSession(card.record.sessionId);
    }
  });
  register("argus.sessions.rename", async (arg) => {
    const card = cardOf(arg);
    if (card) {
      await renameSessionPrompt(sessions, card.record.sessionId);
    }
  });
  register("argus.sessions.markRead", (arg) => {
    const card = cardOf(arg);
    if (card) {
      sessions.markRead(card.record.sessionId);
    }
  });
  register("argus.sessions.archive", async (arg) => {
    const card = cardOf(arg);
    if (card) {
      await archiveWithCleanup(sessions, archiveCleanup, card.record.sessionId);
    }
  });
  register("argus.sessions.unarchive", (arg) => {
    const card = cardOf(arg);
    if (card) {
      sessions.setArchived(card.record.sessionId, false);
    }
  });
  register("argus.sessions.openWorktree", async (arg) => {
    const node = arg as { kind?: string; folder?: string } | undefined;
    if (node?.folder) {
      await openWorktree(node.folder);
    }
  });
  register("argus.sessions.importChats", async () => {
    const days = sessions.retentionDays();
    const records = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Argus: looking for Claude Code chats…" },
      async () => {
        // Let the progress notification show before the synchronous scan.
        await new Promise((resolve) => setTimeout(resolve, 0));
        return findChats(path.join(os.homedir(), ".claude", "projects"), SESSIONS_DIR, Date.now() - days * 86_400_000)
          .map(readChat)
          .filter((record): record is SessionRecord => Boolean(record));
      }
    );
    if (records.length === 0) {
      void vscode.window.showInformationMessage(`Argus: no Claude Code chats from the last ${days} days that aren't already on the board.`);
      return;
    }
    const archive = "Import as Archived";
    const choice = await vscode.window.showInformationMessage(
      `Import ${records.length} Claude Code chat${records.length === 1 ? "" : "s"} from the last ${days} days?`,
      {
        modal: true,
        detail: "They appear on the board as idle (or archived), with their titles and last prompts. Each window shows only chats from its own folders unless argus.sessions.scope is \"all\". It only looks back argus.sessions.retentionDays days."
      },
      "Import",
      archive
    );
    if (!choice) {
      return;
    }
    const written = writeChats(records, SESSIONS_DIR);
    if (choice === archive) {
      sessions.setArchivedMany(written, true);
    }
    void vscode.window.showInformationMessage(`Argus: imported ${written.length} chat${written.length === 1 ? "" : "s"}.`);
  });
  register("argus.sessions.showAttention", () => status.showPicker((card) => openSession(card.record.sessionId)));
  register("argus.sessions.installHooks", () => {
    try {
      const result = installHooks(context.extensionPath);
      tracking.setRemoved(false);
      if (!findNode()) {
        void vscode.window.showWarningMessage("Argus: hooks installed, but Node 24 or newer wasn't found. Install Node 24+ so sessions can report in.");
        return;
      }
      void vscode.window.showInformationMessage(
        result.added + result.updated > 0
          ? `Argus: ${result.added} hook(s) added, ${result.updated} updated in ${result.settingsPath}. New Claude Code sessions will use them.`
          : "Argus: session tracker hooks are already installed and up to date."
      );
    } catch (error) {
      void vscode.window.showErrorMessage(`Argus: could not install hooks: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  const plugins = new PluginHost(context, api);
  context.subscriptions.push(plugins);
  void plugins.load();
  const pluginsTab = createPluginsTab(context.extensionUri, plugins);
  const pluginsTabHandle = api.registerTab(pluginsTab.tab);
  pluginsTab.attach(pluginsTabHandle);
  context.subscriptions.push(pluginsTabHandle, ...pluginsTab.disposables);

  const welcome = new WelcomePanel(context, () => plugins.names());
  context.subscriptions.push(welcome);
  register("argus.welcome", () => welcome.show());
  const whatsNew = new WhatsNewPanel(context);
  context.subscriptions.push(whatsNew);
  register("argus.whatsNew", () => whatsNew.show());
  whatsNew.showOnUpdate();
  welcome.showOnFirstRun();

  register("argus.plugins.browse", () => api.openControlCenter("plugins"));
  register("argus.plugins.reload", () => plugins.reload());
  register("argus.plugins.resetTrust", () => plugins.resetTrust());
  register("argus.plugins.openFolder", () => vscode.env.openExternal(vscode.Uri.file(PLUGINS_DIR)));
  register("argus.plugins.runCommand", async () => {
    const commands = plugins.commands();
    if (commands.length === 0) {
      void vscode.window.showInformationMessage(`Argus: no plugin commands. Plugins live in ${PLUGINS_DIR}.`);
      return;
    }
    const picked = await vscode.window.showQuickPick(
      commands.map((entry) => ({ label: entry.title, description: entry.plugin, command: entry.command })),
      { placeHolder: "Run a plugin command" }
    );
    if (picked) {
      await vscode.commands.executeCommand(picked.command);
    }
  });

  register("argus.sessions.removeHooks", () => {
    try {
      const result = removeHooks();
      tracking.setRemoved(true);
      void vscode.window.showInformationMessage(
        result.removed > 0 || result.skillRemoved
          ? `Argus: removed ${result.removed} hook(s) from ${result.settingsPath}${result.skillRemoved ? " and the old Rename Session skill" : ""}.`
          : "Argus: no session tracker hooks were installed."
      );
    } catch (error) {
      void vscode.window.showErrorMessage(`Argus: could not remove hooks: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  return api;
}

export function deactivate(): Promise<void> {
  return flushTelemetry();
}
