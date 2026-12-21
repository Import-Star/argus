import * as vscode from "vscode";
import type { ChatHost } from "../chat/types";
import { GhPrSyncService } from "./GhPrSyncService";
import { output } from "./log";
import { SessionStore } from "./SessionStore";

// Fetches comments only for PRs whose update time or merge state moved since this window last handed them over.
export class PrActivityWatcher implements vscode.Disposable {
  private readonly handled = new Map<string, string>();
  private running = false;
  private readonly listener: vscode.Disposable;

  public constructor(private readonly sessions: SessionStore, private readonly prSync: GhPrSyncService, private readonly chat: () => ChatHost | undefined) {
    this.listener = sessions.onDidSyncPrs(() => void this.check());
  }

  private async check(): Promise<void> {
    const host = this.chat();
    if (this.running || !host || !vscode.workspace.getConfiguration("argus.chat").get<boolean>("prActivity", false)) {
      return;
    }
    this.running = true;
    try {
      const changed = this.sessions.chatPrs().filter(({ chat, pr }) => this.handled.get(`${chat.sessionId} ${pr.url}`) !== `${pr.updatedAt} ${pr.mergeable}`);
      if (changed.length === 0) {
        return;
      }
      const activity = await this.prSync.fetchActivity([...new Set(changed.map(({ pr }) => pr.url))]);
      for (const { chat, pr } of changed) {
        const found = activity.get(pr.url);
        if (!found) {
          continue;
        }
        try {
          if (await host.notifyPrActivity(chat, found)) {
            this.handled.set(`${chat.sessionId} ${pr.url}`, `${pr.updatedAt} ${pr.mergeable}`);
          }
        } catch (error) {
          output.appendLine(`${new Date().toISOString()} PR activity for ${pr.url} to ${chat.sessionId} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  public dispose(): void {
    this.listener.dispose();
  }
}
