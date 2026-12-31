import * as vscode from "vscode";
import type { Attention } from "../services/projectThreads";
import { formatElapsed } from "../services/SessionStore";
import { SessionCard } from "../types";
import { stateLabel } from "./SessionTreeProvider";

export class AttentionStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
  private readonly disposables: vscode.Disposable[] = [];
  private readonly tick: NodeJS.Timeout;

  public constructor(private readonly attention: () => Attention<SessionCard>, onDidChangeBoard: vscode.Event<void>) {
    this.item.name = "Argus sessions needing you";
    this.item.command = "argus.sessions.showAttention";
    this.disposables.push(onDidChangeBoard(() => this.render()));
    this.tick = setInterval(() => this.render(), 30_000);
    this.render();
    this.item.show();
  }

  public async showPicker(open: (card: SessionCard) => Promise<void>): Promise<void> {
    const { needsYou } = this.attention();
    if (needsYou.length === 0) {
      void vscode.window.showInformationMessage("No Claude Code sessions are waiting on you.");
      return;
    }
    const picked = await vscode.window.showQuickPick(
      needsYou.map(({ card, waiting }) => ({
        label: `$(bell-dot) ${card.record.title ?? "New chat"}`,
        description: `${card.repo} · ${stateLabel(waiting)} ${formatElapsed(waiting.record.stateSince)}`,
        detail: [waiting === card ? undefined : `Thread: ${waiting.record.title ?? "New chat"}`, waiting.record.pending ?? waiting.record.lastMessage].filter(Boolean).join(" · "),
        // A project conversation shows its threads' prompts, but an interrupted thread is resumed from its own chat.
        card: waiting.interrupted ? waiting : card
      })),
      { title: "Sessions needing you", matchOnDescription: true, matchOnDetail: true }
    );
    if (picked) {
      await open(picked.card);
    }
  }

  public dispose(): void {
    clearInterval(this.tick);
    this.item.dispose();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  private render(): void {
    const { needsYou, working } = this.attention();
    if (needsYou.length === 0) {
      this.item.text = `$(telescope) ${working} working`;
      this.item.accessibilityInformation = { label: `Argus: ${working} ${working === 1 ? "session" : "sessions"} working, none waiting on you` };
      this.item.backgroundColor = undefined;
      this.item.tooltip = "Argus: no sessions waiting on you";
      return;
    }
    const oldest = formatElapsed(Math.min(...needsYou.map(({ waiting }) => waiting.record.stateSince)));
    this.item.text = `$(bell-dot) ${needsYou.length} need you · oldest ${oldest}`;
    this.item.accessibilityInformation = { label: `Argus: ${needsYou.length} ${needsYou.length === 1 ? "session needs" : "sessions need"} you, oldest waiting ${oldest}` };
    this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    this.item.tooltip = needsYou.map(({ card, waiting }) => `${card.record.title ?? "New chat"} — ${stateLabel(waiting)}${waiting === card ? "" : ` (${waiting.record.title ?? "New chat"})`}`).join("\n");
  }
}
