import * as fs from "fs";
import * as vscode from "vscode";
import type { ChatLoader } from "../chat/loader";
import { EFFORT_LEVELS, PERMISSION_MODE_CHOICES } from "../chat/protocol";
import { ArgusTab, ChatDetailsItem, SessionCard, SessionChip, TabHandle } from "../types";
import { SessionChipsRegistry } from "../api";
import { ArchiveCleanupRegistry, archiveManyWithCleanup } from "../services/archiveSession";
import { ChatDetailsRegistry } from "../services/chatDetails";
import { openSession } from "../services/openSession";
import { ArgusProject, notesDir, PROJECTS_DIR, projectDir, readProject, writeProject } from "../services/argusProjects";
import { groupThreads, limitGroups, indexProjects, ProjectIndex, waitingReason } from "../services/projectThreads";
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

function wireThread(card: SessionCard) {
  return {
    sessionId: card.record.sessionId,
    title: card.record.title || "New chat",
    column: card.column,
    reason: card.column === "needs-you" ? waitingReason(card) : undefined,
    since: card.record.stateSince,
    where: card.worktree ? `${card.repo} / ${card.worktree}` : card.repo,
    lastMessage: card.column === "working" || card.column === "archived" ? undefined : card.record.lastMessage,
    prs: card.prs.map((pr) => ({ key: pr.key, url: pr.url, state: pr.state, isDraft: pr.isDraft }))
  };
}

// The Details pane keeps 40 items; this leaves room for the state labels and the trailing note.
const MAX_DETAIL_THREADS = 30;

// Lists every project on this machine with its threads grouped by state. Threads come from the project's own files,
// not the board, so they show whichever VS Code window they belong to.
export function createProjectsTab(
  extensionUri: vscode.Uri,
  sessions: SessionStore,
  archiveCleanup: ArchiveCleanupRegistry,
  chips: SessionChipsRegistry,
  chatDetails: ChatDetailsRegistry,
  chat: ChatLoader
): { tab: ArgusTab; attach(handle: TabHandle): void; projectOf(sessionId: string): string | undefined; disposables: vscode.Disposable[] } {
  let handle: TabHandle | undefined;
  let index: ProjectIndex = indexProjects();

  const byRecency = (cards: SessionCard[]) => cards.sort((a, b) => (b.record.lastMessageAt ?? b.record.startedAt) - (a.record.lastMessageAt ?? a.record.startedAt));

  const push = () => {
    const cards = new Map(sessions.cardsFor(index.membership.keys()).map((card) => [card.record.sessionId, card]));
    const projects = index.projects.map(({ project, threadIds }) => {
      const conversation = project.conversationSessionId ? cards.get(project.conversationSessionId) : undefined;
      const threads = byRecency(threadIds.flatMap((id) => cards.get(id) ?? []));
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
        groups: groupThreads(threads).map((group) => ({ id: group.id, label: group.label, threads: group.cards.map(wireThread) }))
      };
    });
    handle?.post({ type: "projects", projects, efforts: EFFORT_LEVELS, modes: PERMISSION_MODE_CHOICES });
  };

  const chipHandle = chips.register((card): SessionChip[] | undefined => {
    const member = index.membership.get(card.record.sessionId);
    return member && [{ text: member.project.name, tooltip: `Project: ${member.project.name}`, command: { command: "argus.projects.openConversation", arguments: [member.project.id] } }];
  });

  const detailsHandle = chatDetails.register({
    sections: (card) => {
      const member = index.membership.get(card.record.sessionId);
      if (member?.role !== "conversation") {
        return undefined;
      }
      const ids = index.projects.find((entry) => entry.project.id === member.project.id)?.threadIds ?? [];
      const threads = byRecency(sessions.cardsFor(ids));
      const groups = limitGroups(groupThreads(threads), MAX_DETAIL_THREADS);
      const shownCount = groups.reduce((sum, group) => sum + group.cards.length, 0);
      const items: ChatDetailsItem[] = groups.flatMap((group) => [
        { type: "note", text: group.label },
        ...group.cards.map((thread): ChatDetailsItem => ({ type: "button", id: `open-${thread.record.sessionId}`, label: thread.record.title || "New chat" }))
      ]);
      if (threads.length > shownCount) {
        items.push({ type: "note", text: `${threads.length - shownCount} older threads in the Projects tab.` });
      }
      return [{ id: "threads", title: "Threads", items: items.length > 0 ? items : [{ type: "note", text: "No threads yet. Ask the conversation to start one." }] }];
    },
    onAction: async (_sessionId, _sectionId, itemId) => {
      const id = itemId.replace(/^open-/, "");
      if (index.membership.get(id)?.role === "thread") {
        await openSession(id);
      }
    }
  });

  const reload = () => {
    index = indexProjects();
    chipHandle.refresh();
    detailsHandle.refresh();
    push();
  };

  let debounce: NodeJS.Timeout | undefined;
  const disposables: vscode.Disposable[] = [chipHandle, detailsHandle, sessions.onDidChange(() => push())];
  try {
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
    const watcher = fs.watch(PROJECTS_DIR, { recursive: true }, (_event, filename) => {
      if (filename && /(^|[\\/])(memory|instructions\.md)([\\/]|$)/.test(filename)) {
        return;
      }
      clearTimeout(debounce);
      debounce = setTimeout(reload, 300);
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
        return;
      }
      if (msg.type === "newProject") {
        await vscode.commands.executeCommand("argus.projects.new");
        return;
      }
      if (msg.type === "archiveThread" || msg.type === "unarchiveThread") {
        if (index.membership.get(msg.sessionId)?.role !== "thread") {
          return;
        }
        if (msg.type === "archiveThread") {
          if (sessions.getCards().some((card) => card.record.sessionId === msg.sessionId)) {
            await archiveManyWithCleanup(sessions, archiveCleanup, [msg.sessionId]);
          } else {
            sessions.setArchived(msg.sessionId, true);
          }
        } else {
          sessions.setArchived(msg.sessionId, false);
        }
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
    disposables
  };
}
