import * as fs from "fs";
import * as vscode from "vscode";
import type { ChatLoader } from "../chat/loader";
import { registerCommand } from "./telemetry";
import { createProject, instructionsFile, listProjects, readProject } from "./argusProjects";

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

export function registerProjectCommands(context: vscode.ExtensionContext, chat: ChatLoader): void {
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
    const folders = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: true, openLabel: "Add Project Folders", title: "Folders the project's chats can work in (optional)" });
    const project = createProject({ name, goal, folders: (folders ?? []).map((folder) => folder.fsPath) });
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
  register("argus.projects.editInstructions", async (arg) => {
    const id = await pickProject(arg);
    if (id) {
      await editInstructions(id);
    }
  });
}
