import * as fs from "fs";
import * as vscode from "vscode";
import type { ChatLoader } from "../chat/loader";
import { EFFORT_LEVELS, PERMISSION_MODE_CHOICES, type ProjectAction, type ProjectOverview } from "../chat/protocol";
import { ArgusTab, SessionCard, SessionChip, TabHandle } from "../types";
import { SessionChipsRegistry } from "../api";
import { ArchiveCleanupRegistry, archiveManyWithCleanup } from "../services/archiveSession";
import { ArgusProject, notesDir, PROJECTS_DIR, projectDir, readProject, writeProject } from "../services/argusProjects";
import { buildOverview, threadGroups } from "../services/projectOverview";
import { Board, buildBoard, indexProjects, ProjectIndex } from "../services/projectThreads";
import { SessionStore } from "../services/SessionStore";

type FromWebview = { type: "ready" } | ProjectAction;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

// Lists every project on this machine with a count of its threads by state. Threads come from the project's own
// files, not the board, so they count whichever VS Code window they belong to.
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
  board(): Board<SessionCard>;
  onDidChangeBoard: vscode.Event<void>;
  overviewFor(sessionId: string): ProjectOverview | undefined;
  onDidChangeOverview: vscode.Event<void>;
  setThreadArchived(sessionId: string, archived: boolean): Promise<void>;
  markRead(sessionId: string): void;
  act(action: ProjectAction): Promise<void>;
  disposables: vscode.Disposable[];
} {
  let handle: TabHandle | undefined;
  const enabled = () => vscode.workspace.getConfiguration("argus").get("projects.enabled", false);
  const load = (): ProjectIndex => (enabled() ? indexProjects() : { projects: [], membership: new Map() });
  let index = load();
  const overviewChanged = new vscode.EventEmitter<void>();
  const boardChanged = new vscode.EventEmitter<void>();

  // Every refresh makes a new cards array, so one result serves every view until sessions or projects change.
  let built: { cards: SessionCard[]; index: ProjectIndex; board: Board<SessionCard> } | undefined;
  const board = (): Board<SessionCard> => {
    const cards = sessions.getCards();
    if (built?.cards !== cards || built.index !== index) {
      built = { cards, index, board: buildBoard(cards, index, (threadIds) => sessions.cardsFor(threadIds)) };
    }
    return built.board;
  };

  const overviewFor = (sessionId: string): ProjectOverview | undefined => {
    const member = index.membership.get(sessionId);
    if (member?.role !== "conversation") {
      return undefined;
    }
    const others = index.projects.map((entry) => entry.project).filter((project) => !project.archived || project.id === member.project.id);
    return buildOverview(member.project, sessions.cardsFor(index.projects.find((entry) => entry.project.id === member.project.id)?.threadIds ?? []), others);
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

  // The user's mark read action. Opening a conversation only calls sessions.markRead, so it leaves the threads alone.
  const markRead = (sessionId: string): void => {
    const member = index.membership.get(sessionId);
    if (member?.role === "conversation") {
      sessions.dismissInterrupted(index.projects.find((entry) => entry.project.id === member.project.id)?.threadIds ?? []);
    }
    sessions.markRead(sessionId);
  };

  const push = () => {
    const projects = index.projects.map(({ project, threadIds }) => ({
      id: project.id,
      name: project.name,
      goal: project.goal,
      paused: project.paused,
      archived: project.archived,
      counts: threadGroups(sessions.cardsFor(threadIds)).map((group) => ({ id: group.id, label: group.label, count: group.threads.length }))
    }));
    handle?.post({ type: "projects", projects });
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
    boardChanged.fire();
  };

  let debounce: NodeJS.Timeout | undefined;
  let needsReload = false;
  const disposables: vscode.Disposable[] = [chipHandle, overviewChanged, boardChanged, vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("argus.projects.enabled") && reload()), sessions.onDidChange(() => (push(), overviewChanged.fire(), boardChanged.fire()))];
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

  const act = async (msg: ProjectAction): Promise<void> => {
    if (msg.type === "newProject") {
      await vscode.commands.executeCommand("argus.projects.new");
      return;
    }
    const project = projectOf(msg.id);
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
        return;
      }
      await act(msg);
    }
  };

  return {
    tab,
    attach(h: TabHandle) {
      handle = h;
    },
    projectOf: (sessionId) => index.membership.get(sessionId)?.project.name,
    board,
    onDidChangeBoard: boardChanged.event,
    overviewFor,
    onDidChangeOverview: overviewChanged.event,
    setThreadArchived,
    markRead,
    act,
    disposables
  };
}
