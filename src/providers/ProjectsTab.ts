import * as fs from "fs";
import * as vscode from "vscode";
import type { ChatLoader } from "../chat/loader";
import { EFFORT_LEVELS, PERMISSION_MODE_CHOICES, type ProjectOverview } from "../chat/protocol";
import { ArgusTab, SessionCard, SessionChip, TabHandle } from "../types";
import { SessionChipsRegistry } from "../api";
import { ArchiveCleanupRegistry, archiveManyWithCleanup } from "../services/archiveSession";
import { ArgusProject, notesDir, PROJECTS_DIR, projectDir, readProject, writeProject } from "../services/argusProjects";
import { buildOverview, threadGroups } from "../services/projectOverview";
import { boardCards, indexProjects, ProjectIndex } from "../services/projectThreads";
import { SessionStore } from "../services/SessionStore";

type FromWebview =
  | { type: "ready" }
  | { type: "newProject" }
  | { type: "openConversation"; id: string }
  | { type: "newChat"; id: string }
  | { type: "editInstructions"; id: string }
  | { type: "openNotes"; id: string }
  | { type: "archiveProject"; id: string; archived: boolean }
  | { type: "saveProject"; id: string; fields: Record<string, unknown> }
  | { type: "setWorktrees"; id: string; on: boolean }
  | { type: "setPaused"; id: string; paused: boolean }
  | { type: "deleteProject"; id: string }
  | { type: "addFolder"; id: string }
  | { type: "removeFolder"; id: string; folder: string }
  | { type: "archiveThread"; sessionId: string }
  | { type: "unarchiveThread"; sessionId: string };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

// Lists every project on this machine with its threads grouped by state. Threads come from the project's own files,
// not the board, so they show whichever VS Code window they belong to.
export function createProjectsTab(
  extensionUri: vscode.Uri,
  sessions: SessionStore,
  archiveCleanup: ArchiveCleanupRegistry,
  chips: SessionChipsRegistry,
  chat: ChatLoader
): {
  tab: ArgusTab;
  attach(handle: TabHandle): void;
  projectOf(sessionId: string): string | undefined;
  boardCards(cards: readonly SessionCard[]): SessionCard[];
  overviewFor(sessionId: string): ProjectOverview | undefined;
  onDidChangeOverview: vscode.Event<void>;
  setThreadArchived(sessionId: string, archived: boolean): Promise<void>;
  openSettings(projectId: string): Promise<void>;
  disposables: vscode.Disposable[];
} {
  let handle: TabHandle | undefined;
  const enabled = () => vscode.workspace.getConfiguration("argus").get("projects.enabled", false);
  const load = (): ProjectIndex => (enabled() ? indexProjects() : { projects: [], membership: new Map() });
  let index = load();
  let pendingSelect: { id: string; at: number } | undefined;
  const overviewChanged = new vscode.EventEmitter<void>();

  const overviewFor = (sessionId: string): ProjectOverview | undefined => {
    const member = index.membership.get(sessionId);
    if (member?.role !== "conversation") {
      return undefined;
    }
    return buildOverview(member.project, sessions.cardsFor(index.projects.find((entry) => entry.project.id === member.project.id)?.threadIds ?? []));
  };

  const setThreadArchived = async (sessionId: string, archived: boolean) => {
    if (index.membership.get(sessionId)?.role !== "thread") {
      return;
    }
    if (!archived) {
      sessions.setArchived(sessionId, false);
    } else if (sessions.getCards().some((card) => card.record.sessionId === sessionId)) {
      await archiveManyWithCleanup(sessions, archiveCleanup, [sessionId]);
    } else {
      sessions.setArchived(sessionId, true);
    }
  };

  const push = () => {
    const cards = new Map(sessions.cardsFor(index.membership.keys()).map((card) => [card.record.sessionId, card]));
    const projects = index.projects.map(({ project, threadIds }) => {
      const conversation = project.conversationSessionId ? cards.get(project.conversationSessionId) : undefined;
      const threads = threadIds.flatMap((id) => cards.get(id) ?? []);
      return {
        id: project.id,
        name: project.name,
        goal: project.goal,
        folders: project.folders,
        conversationModel: project.conversationModel,
        threadModel: project.threadModel,
        threadEffort: project.threadEffort,
        threadPermissionMode: project.threadPermissionMode,
        conversationSessionId: conversation?.record.sessionId,
        worktrees: project.worktrees,
        paused: project.paused,
        archived: project.archived,
        notes: notesDir(project.id),
        groups: threadGroups(threads)
      };
    });
    handle?.post({ type: "projects", projects, efforts: EFFORT_LEVELS, modes: PERMISSION_MODE_CHOICES });
  };

  const chipHandle = chips.register((card): SessionChip[] | undefined => {
    const member = index.membership.get(card.record.sessionId);
    return member && [{ text: member.project.name, tooltip: `Project: ${member.project.name}`, command: { command: "argus.projects.openConversation", arguments: [member.project.id] } }];
  });

  const reload = () => {
    index = load();
    chipHandle.refresh();
    push();
    overviewChanged.fire();
  };

  let debounce: NodeJS.Timeout | undefined;
  let needsReload = false;
  const disposables: vscode.Disposable[] = [chipHandle, overviewChanged, vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("argus.projects.enabled") && reload()), sessions.onDidChange(() => (push(), overviewChanged.fire()))];
  try {
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
    const watcher = fs.watch(PROJECTS_DIR, { recursive: true }, (_event, filename) => {
      needsReload ||= !(filename && /(^|[\\/])(memory|instructions\.md)([\\/]|$)/.test(filename));
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        const changed = needsReload ? reload : () => overviewChanged.fire();
        needsReload = false;
        changed();
      }, 300);
    });
    disposables.push({ dispose: () => (watcher.close(), clearTimeout(debounce)) });
  } catch {
    // No watcher: the tab shows projects as of startup and when it is next opened.
  }

  // Read fresh, so saving a field doesn't overwrite one the chat daemon wrote since the last scan.
  const projectOf = (id: unknown): ArgusProject | undefined => {
    const known = index.projects.find((entry) => entry.project.id === id);
    return known && readProject(known.project.id);
  };

  const tab: ArgusTab = {
    id: "projects",
    title: "Projects",
    order: 50,
    script: vscode.Uri.joinPath(extensionUri, "media", "projects.js"),
    style: vscode.Uri.joinPath(extensionUri, "media", "projects.css"),
    onMessage: async (message: unknown) => {
      const msg = message as FromWebview;
      if (msg.type === "ready") {
        reload();
        if (pendingSelect && Date.now() - pendingSelect.at < 10_000) {
          handle?.post({ type: "select", id: pendingSelect.id });
        }
        pendingSelect = undefined;
        return;
      }
      if (msg.type === "newProject") {
        await vscode.commands.executeCommand("argus.projects.new");
        return;
      }
      if (msg.type === "archiveThread" || msg.type === "unarchiveThread") {
        await setThreadArchived(msg.sessionId, msg.type === "archiveThread");
        return;
      }
      const project = projectOf((msg as { id?: unknown }).id);
      if (!project) {
        return;
      }
      switch (msg.type) {
        case "openConversation":
          await vscode.commands.executeCommand("argus.projects.openConversation", project.id);
          return;
        case "newChat":
          await vscode.commands.executeCommand("argus.projects.newChat", project.id);
          return;
        case "editInstructions":
          await vscode.commands.executeCommand("argus.projects.editInstructions", project.id);
          return;
        case "openNotes":
          await vscode.env.openExternal(vscode.Uri.file(notesDir(project.id)));
          return;
        case "archiveProject":
          writeProject({ ...project, archived: msg.archived === true });
          return;
        case "setWorktrees":
          writeProject({ ...project, worktrees: msg.on === true });
          return;
        case "setPaused": {
          const paused = msg.paused === true;
          writeProject({ ...project, paused });
          if (paused) {
            const working = sessions.cardsFor(index.projects.find((entry) => entry.project.id === project.id)?.threadIds ?? []).filter((card) => card.column === "working");
            await Promise.all(working.map((card) => chat.host?.interruptSession(card.record.sessionId)));
          }
          return;
        }
        case "deleteProject": {
          const choice = await vscode.window.showWarningMessage(`Delete project ${project.name}?`, { modal: true, detail: "This removes its instructions, notes and thread list from this machine. Its chats stay as ordinary chats." }, "Delete");
          if (choice === "Delete") {
            fs.rmSync(projectDir(project.id), { recursive: true, force: true });
            reload();
          }
          return;
        }
        case "saveProject": {
          const { name, goal, conversationModel, threadModel, threadEffort, threadPermissionMode } = msg.fields ?? {};
          writeProject({
            ...project,
            name: text(name) || project.name,
            goal: text(goal),
            conversationModel: text(conversationModel) || undefined,
            threadModel: text(threadModel) || undefined,
            threadEffort: EFFORT_LEVELS.find((level) => level === text(threadEffort)),
            threadPermissionMode: PERMISSION_MODE_CHOICES.find((mode) => mode.value === text(threadPermissionMode))?.value
          });
          return;
        }
        case "addFolder": {
          const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: true, openLabel: "Add Project Folders" });
          const added = (picked ?? []).map((folder) => folder.fsPath).filter((folder) => !project.folders.includes(folder));
          if (added.length > 0) {
            writeProject({ ...project, folders: [...project.folders, ...added] });
          }
          return;
        }
        case "removeFolder":
          writeProject({ ...project, folders: project.folders.filter((folder) => folder !== msg.folder) });
          return;
        default:
          return;
      }
    }
  };

  return {
    tab,
    attach(h: TabHandle) {
      handle = h;
    },
    projectOf: (sessionId) => index.membership.get(sessionId)?.project.name,
    boardCards: (cards) => boardCards([...cards], index, (threadIds) => sessions.cardsFor(threadIds)),
    overviewFor,
    onDidChangeOverview: overviewChanged.event,
    setThreadArchived,
    openSettings: async (projectId) => {
      pendingSelect = { id: projectId, at: Date.now() };
      await vscode.commands.executeCommand("argus.openControlCenter", "projects");
      handle?.post({ type: "select", id: projectId });
    },
    disposables
  };
}
