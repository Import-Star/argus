import * as vscode from "vscode";
import { ArgusApi, ArgusChatExtension, ArgusTab, ChatDetailsProvider, ChatExtensionHandle, CleanupItem, NewChatOptions, PrSummary, SearchSource, SearchSourceHandle, SessionCard, SessionChip, TabHandle } from "./types";
import { SearchRegistry } from "./services/search";
import { ModelCatalog } from "./services/modelCatalog";
import { ChatDetailsRegistry } from "./services/chatDetails";
import { ChatExtensionRegistry } from "./services/chatExtensions";
import { ArchiveCleanupRegistry } from "./services/archiveSession";
import { GhPrSyncService } from "./services/GhPrSyncService";
import { openSession, startChat } from "./services/openSession";
import { parsePullRequestLinks } from "./services/PrLinkParser";
import { SessionStore } from "./services/SessionStore";
import { ControlCenter } from "./providers/ControlCenter";

const LINK_PLUGIN = /^[a-z0-9-]+$/;
const LINK_ID = /^[A-Za-z0-9_.-]+$/;

// Backs ArgusApi.registerSessionChips. Chips are recomputed on every render; `refresh()` lets a plugin ask the
// Sessions tab to re-pull them without waiting for the next session change.
export class SessionChipsRegistry {
  private readonly providers = new Set<(card: SessionCard) => SessionChip[] | undefined>();
  private readonly emitter = new vscode.EventEmitter<void>();
  public readonly onDidRefresh = this.emitter.event;

  public register(provider: (card: SessionCard) => SessionChip[] | undefined): vscode.Disposable & { refresh(): void } {
    this.providers.add(provider);
    return {
      dispose: () => this.providers.delete(provider),
      refresh: () => this.emitter.fire()
    };
  }

  public chipsFor(card: SessionCard): SessionChip[] {
    const chips: SessionChip[] = [];
    for (const provider of this.providers) {
      try {
        const result = provider(card);
        if (result) {
          chips.push(...result);
        }
      } catch (error) {
        console.warn(`Argus: a session chip provider threw: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return chips;
  }
}

// Backs ArgusApi.registerSessionClaims. A claimed session is left off the Sessions board (the Control Center tab and
// the sidebar) so a plugin can show it in its own view instead, the way the board leaves out a project's threads.
export class SessionClaimsRegistry {
  private readonly providers = new Set<(card: SessionCard) => boolean>();
  private readonly emitter = new vscode.EventEmitter<void>();
  public readonly onDidRefresh = this.emitter.event;

  public register(provider: (card: SessionCard) => boolean): vscode.Disposable & { refresh(): void } {
    this.providers.add(provider);
    this.emitter.fire();
    return {
      dispose: () => {
        this.providers.delete(provider);
        this.emitter.fire();
      },
      refresh: () => this.emitter.fire()
    };
  }

  public isClaimed(card: SessionCard): boolean {
    for (const provider of this.providers) {
      try {
        if (provider(card) === true) {
          return true;
        }
      } catch (error) {
        console.warn(`Argus: a session claim provider threw: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return false;
  }

  public unclaimed<T extends SessionCard>(cards: readonly T[]): T[] {
    return this.providers.size === 0 ? [...cards] : cards.filter((card) => !this.isClaimed(card));
  }
}

export interface ArgusServices {
  sessions: SessionStore;
  prSync: GhPrSyncService;
  controlCenter: ControlCenter;
  chips: SessionChipsRegistry;
  claims: SessionClaimsRegistry;
  archiveCleanup: ArchiveCleanupRegistry;
  chatDetails: ChatDetailsRegistry;
  chatExtensions: ChatExtensionRegistry;
  search: SearchRegistry;
  models: ModelCatalog;
}

export function createApi(services: ArgusServices): ArgusApi {
  const { sessions, prSync, controlCenter, chips, claims, archiveCleanup, chatDetails, chatExtensions, search, models } = services;

  return {
    version: 1,

    sessions: {
      getCards(): readonly SessionCard[] {
        return sessions.getCards();
      },
      onDidChange: sessions.onDidChange,
      async open(sessionId: string, options?: { draft?: string }): Promise<void> {
        sessions.markRead(sessionId);
        await openSession(sessionId, undefined, options?.draft);
      },
      async review(sessionId: string, target: { prUrl?: string; worktree?: string }): Promise<void> {
        await vscode.commands.executeCommand("argus.diffReview.open", sessionId, target);
      },
      async start(options: { prompt: string; link?: { plugin: string; id: string }; viewColumn?: vscode.ViewColumn } & NewChatOptions): Promise<void> {
        let prompt = options.prompt;
        if (options.link) {
          if (!LINK_PLUGIN.test(options.link.plugin) || !LINK_ID.test(options.link.id)) {
            throw new Error(`Argus: invalid session link {plugin: ${options.link.plugin}, id: ${options.link.id}}.`);
          }
          prompt = `${prompt}\n\n[argus:${options.link.plugin}:${options.link.id}]`;
        }
        await startChat(prompt, options.viewColumn, { model: options.model, effort: options.effort, cwd: options.cwd });
      }
    },

    models: {
      list: () => models.list(),
      onDidChange: (listener) => models.onDidChange(listener)
    },

    prs: {
      parse(text: string): string[] {
        return parsePullRequestLinks(text).map((ref) => ref.url);
      },
      async get(urls: readonly string[], options?: { refresh?: boolean }): Promise<Map<string, PrSummary>> {
        return prSync.summarize([...urls], options?.refresh === true);
      },
      async available(): Promise<{ ok: boolean; message?: string }> {
        return prSync.checkGhAvailable();
      }
    },

    registerTab(tab: ArgusTab): TabHandle {
      return controlCenter.registerTab(tab);
    },

    async openControlCenter(tabId?: string): Promise<void> {
      await controlCenter.openControlCenter(tabId);
    },

    registerSessionChips(provider: (card: SessionCard) => SessionChip[] | undefined): vscode.Disposable & { refresh(): void } {
      return chips.register(provider);
    },

    registerSessionClaims(provider: (card: SessionCard) => boolean): vscode.Disposable & { refresh(): void } {
      return claims.register(provider);
    },

    registerArchiveCleanup(provider: (card: SessionCard) => Promise<CleanupItem[]> | CleanupItem[]): vscode.Disposable {
      return archiveCleanup.register(provider);
    },

    registerChatDetails(provider: ChatDetailsProvider): vscode.Disposable & { refresh(): void } {
      return chatDetails.register(provider);
    },

    registerChatExtension(extension: ArgusChatExtension): ChatExtensionHandle {
      return chatExtensions.register(extension);
    },

    registerSearchSource(source: SearchSource): SearchSourceHandle {
      return search.register(source);
    }
  };
}
