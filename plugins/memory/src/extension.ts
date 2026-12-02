import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import type { ArgusApi, ArgusPluginContext } from "../../../api/index";
import { defaultProjectsDir, deleteMemory, INDEX, listProjects, memoryPath, readProject, unlinkFromIndex } from "./memoryStore";

type FromWebview =
  | { type: "ready" }
  | { type: "refresh" }
  | { type: "select"; project: string }
  | { type: "open"; file: string }
  | { type: "delete"; file: string }
  | { type: "unlink"; file: string };

const SELECTED = "project";

export function activate(argus: ArgusApi, context: ArgusPluginContext): void {
  const projectsDir = () => {
    const configured = context.config.get<string>("projectsDir", "").trim();
    return configured ? path.resolve(configured.replace(/^~(?=$|[/\\])/, os.homedir())) : defaultProjectsDir();
  };
  const projects = () => listProjects(projectsDir());

  // Remembered choice first, then the project this window is in, then the one with the most memories.
  const selected = () => {
    const all = projects();
    const remembered = all.find((project) => project.id === context.globalState.get<string>(SELECTED));
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const here = folder ? all.find((project) => project.label === folder || folder.startsWith(project.label + path.sep)) : undefined;
    return { all, project: remembered ?? here ?? all[0] };
  };

  const push = () => {
    const { all, project } = selected();
    const memory = project ? readProject(project.dir) : undefined;
    handle.post({ type: "memory", projects: all, project: project?.id, projectsDir: projectsDir(), ...memory });
    handle.setBadge(memory?.problems.length || undefined);
  };

  const withProject = async (run: (dir: string) => Promise<void> | void) => {
    const { project } = selected();
    if (!project) {
      return;
    }
    try {
      await run(project.dir);
    } catch (error) {
      void vscode.window.showErrorMessage(`Argus Memory: ${error instanceof Error ? error.message : String(error)}`);
    }
    push();
  };

  const handle = argus.registerTab({
    id: "memory",
    title: "Memory",
    order: 500,
    script: vscode.Uri.joinPath(context.extensionUri, "media", "memory.js"),
    style: vscode.Uri.joinPath(context.extensionUri, "media", "memory.css"),
    onDidChangeVisibility: (visible) => visible && push(),
    onMessage: async (message: unknown) => {
      const msg = message as FromWebview;
      switch (msg.type) {
        case "ready":
        case "refresh":
          push();
          return;
        case "select":
          await context.globalState.update(SELECTED, msg.project);
          push();
          return;
        case "open":
          await withProject(async (dir) => {
            await vscode.window.showTextDocument(vscode.Uri.file(memoryPath(dir, msg.file)));
          });
          return;
        case "delete": {
          const choice = await vscode.window.showWarningMessage(
            `Delete the memory ${msg.file}? Its line in ${INDEX} is removed too.`,
            { modal: true },
            "Delete"
          );
          if (choice === "Delete") {
            await withProject((dir) => deleteMemory(dir, msg.file));
          }
          return;
        }
        case "unlink":
          await withProject((dir) => unlinkFromIndex(dir, msg.file));
          return;
      }
    }
  });
  context.subscriptions.push(
    handle,
    vscode.commands.registerCommand("argus.memory.open", () => argus.openControlCenter("memory")),
    // Edits made in the editor show up without a manual refresh.
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (handle.visible && document.uri.fsPath.startsWith(projectsDir())) {
        push();
      }
    })
  );
}
