import * as fs from "fs";
import * as vscode from "vscode";
import type { ChatLoader } from "../chat/loader";
import { registerCommand } from "./telemetry";
import { createProject, instructionsFile, listProjects, readProject } from "./argusProjects";
import { indexProjects, moveIntoProject } from "./projectThreads";
import type { SessionStore } from "./SessionStore";
import type { SessionCard } from "../types";

const summaryPrompt = (chats: string[]): string =>
  `I moved these existing chats into the project as threads:\n${chats.join("\n")}\n\nAsk each of them with message_thread for a short summary of its state: what it was working on, what's done, its branch and pull request if any, and what's left. Then tell me what each said.`;

// The window's folders, ticked; other folders come from a folder dialog.
async function pickFolders(): Promise<string[] | undefined> {
  const open = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  const other = { label: "$(folder-opened) Choose other folders…", folder: "" };
  const items = [...open.map((folder) => ({ label: folder, folder, picked: true })), other];
  const picked = open.length === 0 ? [other] : await vscode.window.showQuickPick(items, { canPickMany: true, title: "Folders the project's chats can work in", placeHolder: "This window's folders are ticked" });
  if (!picked) {
    return undefined;
  }
  const chosen = picked.filter((item) => item !== other).map((item) => item.folder);
  if (!picked.includes(other)) {
    return chosen;
  }
  const extra = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: true, openLabel: "Add Project Folders", title: "Folders the project's chats can work in (optional)" });
  return [...chosen, ...(extra ?? []).map((folder) => folder.fsPath).filter((folder) => !chosen.includes(folder))];
}

async function pickProject(arg: unknown): Promise<string | undefined> {
  if (typeof arg === "string") {
    return arg;
  }
  const projects = listProjects().filter((project) => !project.archived);
  if (projects.length === 0) {
    void vscode.window.showInformationMessage("Argus: no projects yet. Run Argus: New Project first.");
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(projects.map((project) => ({ label: project.name, description: project.goal, id: project.id })), { placeHolder: "Which project?" });
  return pick?.id;
}

async function editInstructions(id: string): Promise<void> {
  if (!readProject(id)) {
    return;
  }
  const file = instructionsFile(id);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, "");
  }
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
}

export function registerProjectCommands(context: vscode.ExtensionContext, chat: ChatLoader, sessions: SessionStore): void {
  const register = (command: string, handler: (arg?: unknown) => unknown) => context.subscriptions.push(registerCommand(command, handler));
  register("argus.projects.new", async () => {
    const name = (await vscode.window.showInputBox({ prompt: "Project name", validateInput: (value) => (value.trim() ? undefined : "Enter a name") }))?.trim();
    if (!name) {
      return;
    }
    const goalInput = await vscode.window.showInputBox({ prompt: "What is the project for? (optional)" });
    if (goalInput === undefined) {
      return;
    }
    const goal = goalInput.trim();
    const folders = await pickFolders();
    if (!folders) {
      return;
    }
    const project = createProject({ name, goal, folders });
    const choice = await vscode.window.showInformationMessage(`Argus: created project ${project.name}.`, "Edit Instructions", "New Chat");
    if (choice === "Edit Instructions") {
      await editInstructions(project.id);
    } else if (choice === "New Chat") {
      await chat.host?.openInProject(project.id);
    }
  });
  register("argus.projects.newChat", async (arg) => {
    const id = await pickProject(arg);
    if (id) {
      await chat.host?.openInProject(id);
    }
  });
  register("argus.projects.openConversation", async (arg) => {
    const id = await pickProject(arg);
    if (id) {
      await chat.host?.openConversation(id);
    }
  });
  // From a board card, the board's bulk bar (session ids), or the palette, which lists the board's sessions.
  register("argus.projects.moveToProject", async (arg) => {
    const cards = sessions.getCards().filter((card) => card.column !== "archived");
    const node = arg as { kind?: string; card?: SessionCard } | undefined;
    const ids = Array.isArray(arg) ? arg.filter((id): id is string => typeof id === "string") : node?.kind === "session" && node.card ? [node.card.record.sessionId] : undefined;
    const chosen = ids
      ? sessions.cardsFor(ids)
      : (await vscode.window.showQuickPick(cards.map((card) => ({ label: card.record.title || "New chat", description: card.repo, card })), { canPickMany: true, title: "Move chats into a project" }))?.map((item) => item.card);
    if (!chosen?.length) {
      return;
    }
    const id = await pickProject(undefined);
    const project = id && readProject(id);
    if (!project) {
      return;
    }
    // Argus's own chat processes are in Claude Code's registry too, so `open` alone doesn't mean a terminal.
    const argus = new Set([...((await chat.host?.daemonSessions()) ?? []), ...chosen.map((card) => card.record.sessionId).filter((sessionId) => chat.host?.isChatSession(sessionId))]);
    const { moved, skipped } = moveIntoProject(project.id, chosen, indexProjects(), (sessionId) => Boolean(chosen.find((card) => card.record.sessionId === sessionId)?.open) && !argus.has(sessionId));
    const waiting = moved.filter((sessionId) => argus.has(sessionId) && !chat.host?.restartIfIdle(sessionId));
    const lines = [
      moved.length ? `Moved ${moved.length} chat${moved.length === 1 ? "" : "s"} into ${project.name}.` : `Nothing moved into ${project.name}.`,
      waiting.length ? `${waiting.length} busy or open in another window: ${waiting.length === 1 ? "it gets" : "they get"} the project setup when ${waiting.length === 1 ? "its" : "their"} Claude process next starts, or type /restart in ${waiting.length === 1 ? "it" : "them"} once the turn ends.` : "",
      ...skipped.map((reason) => `Skipped ${reason}.`)
    ].filter(Boolean);
    const ask = moved.length ? await vscode.window.showInformationMessage(lines.join(" "), "Ask for Summaries", "Open Conversation") : void vscode.window.showWarningMessage(lines.join(" "));
    if (ask) {
      await chat.host?.openConversation(project.id, ask === "Ask for Summaries" ? summaryPrompt(chosen.filter((card) => moved.includes(card.record.sessionId)).map((card) => `- ${card.record.sessionId} "${card.record.title || "New chat"}"`)) : undefined);
    }
  });
  register("argus.projects.editInstructions", async (arg) => {
    const id = await pickProject(arg);
    if (id) {
      await editInstructions(id);
    }
  });
}
