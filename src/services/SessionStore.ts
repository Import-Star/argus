import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { PrCheck, PrSummary, SessionBoardState, SessionCard, SessionColumn, SessionRecord } from "../types";
import { readBackgroundAgents, withAgentTimers } from "./backgroundAgents";
import { GhPrSyncService } from "./GhPrSyncService";
import { output } from "./log";
import { searchTerms, snippet } from "./search";
import { TranscriptIndex, TranscriptRef } from "./TranscriptIndex";
import { addToGroup, CardGroup, groupCards, GroupOf, pruneGroups, removeFromGroup } from "./sessionGroups";
import { isDismissed, threadReason } from "./projectThreads";
import { columnFor, isArchivedManually, isArchiveExpired, isInterrupted, LiveChat, needsYouRank, RegistryEntry, seenReplies, withLiveChats } from "./sessionColumn";
import { describeCwd, existingWorktrees, replaceFileSync } from "./paths";
import { windowFilter } from "./windowScope";

const ARGUS_DIR = path.join(os.homedir(), ".claude", "argus");
export const SESSIONS_DIR = path.join(ARGUS_DIR, "sessions");
const REGISTRY_DIR = path.join(os.homedir(), ".claude", "sessions");
const BOARD_STATE_FILE = path.join(ARGUS_DIR, "board.json");
const PR_CACHE_FILE = path.join(ARGUS_DIR, "prs.json");

export const COLUMN_ORDER: SessionColumn[] = ["needs-you", "working", "scheduled", "idle", "pr-open", "archived"];
export const COLUMN_LABEL: Record<SessionColumn, string> = {
  "needs-you": "Needs you",
  working: "Working",
  scheduled: "Scheduled",
  "pr-open": "PR open",
  idle: "Idle",
  archived: "Archived"
};


export class SessionStore implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<SessionCard[]>();
  public readonly onDidChange = this.emitter.event;
  private readonly prsSynced = new vscode.EventEmitter<void>();
  // Fires after a PR sync took new results from GitHub or another window.
  public readonly onDidSyncPrs = this.prsSynced.event;
  private cards: SessionCard[] = [];
  private groupOf: GroupOf = {};
  private groups: CardGroup<SessionCard>[] = [];
  private prByUrl = readPrCache();
  private readonly prsLookedUp = new Set<string>();
  private readonly branchesLookedUp = new Set<string>();
  public prsRefreshedAt?: number;
  public prsRefreshing = false;
  private watchers: fs.FSWatcher[] = [];
  private debounce?: NodeJS.Timeout;
  private markingSeen = false;
  private focusListener?: vscode.Disposable;
  private readonly scopeListeners: vscode.Disposable[] = [];
  private prTimer?: NodeJS.Timeout;
  private retentionTimer?: NodeJS.Timeout;
  private readonly transcripts = new TranscriptIndex();
  // Open project threads from outside this window's scope: their timers are only known once their transcript is read.
  private readonly outsideThreads = new Map<string, TranscriptRef>();
  private usageScan?: Promise<void>;
  private usageRescan = false;
  private liveChats: () => LiveChat[] = () => [];
  private isViewing: (sessionId: string) => boolean = () => false;

  public constructor(private readonly prSync: GhPrSyncService) {
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
    for (const dir of [SESSIONS_DIR, REGISTRY_DIR]) {
      try {
        this.watchers.push(fs.watch(dir, () => this.scheduleRefresh()));
      } catch {
        // Directory missing until the first session runs; polling below covers it.
      }
    }
    this.prTimer = setInterval(() => void this.refreshPrs(), this.prRefreshMs());
    // Lookups fail while the laptop sleeps; refresh as soon as the user is back.
    this.focusListener = vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        this.markSeenRead();
        void this.refreshPrs();
      }
    });
    // Each VS Code window only shows sessions for its own folders.
    this.scopeListeners.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("argus.sessions.scope")) {
          this.refresh();
        }
      })
    );
    this.cleanupOldSessions();
    this.retentionTimer = setInterval(() => this.cleanupOldSessions(), 3_600_000);
    void this.refreshPrs();
  }

  // Set by Argus chat: whether a session's chat is in front of the user.
  public setViewing(isViewing: ((sessionId: string) => boolean) | undefined): void {
    this.isViewing = isViewing ?? (() => false);
  }

  public setLiveChats(provider: (() => LiveChat[]) | undefined): void {
    this.liveChats = provider ?? (() => []);
    this.scheduleRefresh();
  }

  public getCards(): SessionCard[] {
    return this.cards;
  }

  public getGroupOf(): GroupOf {
    return this.groupOf;
  }

  public getGroups(): CardGroup<SessionCard>[] {
    return this.groups;
  }

  public addToGroup(newSessionId: string, existingSessionId: string): void {
    this.mutateBoardState((state) => {
      state.groupOf = addToGroup(state.groupOf, newSessionId, existingSessionId);
    });
  }

  public removeFromGroup(sessionId: string): void {
    this.mutateBoardState((state) => {
      state.groupOf = removeFromGroup(state.groupOf, sessionId);
    });
  }

  // Cards for the given sessions whatever window they belong to; the board's own cards are limited to this window.
  public cardsFor(sessionIds: Iterable<string>): SessionCard[] {
    const wanted = new Set(sessionIds);
    const state = this.readBoardState();
    const registry = this.readRegistry();
    const cards = this.readRecords()
      .filter((record) => wanted.has(record.sessionId))
      .map((record) => this.toCard(record, registry.get(record.sessionId), state))
      .filter((card): card is SessionCard => card !== undefined);
    const inWindow = new Set(this.cards.map((card) => card.record.sessionId));
    let added = false;
    for (const { open, record } of cards) {
      if (open && record.transcriptPath && !inWindow.has(record.sessionId)) {
        added ||= !this.outsideThreads.has(record.sessionId);
        this.outsideThreads.set(record.sessionId, { sessionId: record.sessionId, transcriptPath: record.transcriptPath });
      } else {
        this.outsideThreads.delete(record.sessionId);
      }
    }
    if (added) {
      this.scanUsage();
    }
    return cards;
  }

  public refresh(): void {
    const state = this.readBoardState();
    const registry = this.readRegistry();
    const records = this.readRecords();
    for (const record of records) {
      record.worktrees = existingWorktrees(record.worktrees);
      const entry = registry.get(record.sessionId);
      // A /rename name lives only in Claude Code's registry, which drops it when the session closes.
      const name = entry?.nameSource === "user" ? entry.name?.slice(0, 120) : undefined;
      if (name && name !== record.title && record.titleSource !== "user") {
        record.title = name;
        this.saveTitle(record.sessionId, name);
      }
    }
    const inWindow = windowFilter();

    this.cards = records
      .filter(inWindow)
      .map((record) => this.toCard(record, registry.get(record.sessionId), state))
      .filter((card): card is SessionCard => card !== undefined)
      .sort((a, b) => {
        const byColumn = COLUMN_ORDER.indexOf(a.column) - COLUMN_ORDER.indexOf(b.column);
        const byRank = byColumn === 0 ? (a.needsYouRank ?? 0) - (b.needsYouRank ?? 0) : 0;
        return byColumn || byRank || (b.record.lastMessageAt ?? b.record.startedAt) - (a.record.lastMessageAt ?? a.record.startedAt);
      });

    // Marking a reply read refreshes again, and that refresh shows the board.
    if (this.markSeenRead()) {
      return;
    }
    this.groupOf = state.groupOf;
    this.groups = groupCards(this.cards, state.groupOf);
    this.emitter.fire(this.cards);
    this.scanUsage();
    this.lookUpNewPrs(records);
    this.lookUpPrBranches(records);
  }

  // A `gh pr create` whose output had no URL leaves its branch in `<id>.pr-branches`; the PR found goes in `<id>.prs`.
  private lookUpPrBranches(records: SessionRecord[]): void {
    for (const record of records) {
      for (const line of sessionLines(record.sessionId, "pr-branches")) {
        const key = `${record.sessionId} ${line}`;
        if (this.branchesLookedUp.has(key)) {
          continue;
        }
        this.branchesLookedUp.add(key);
        const note = JSON.parse(line) as { dir: string; branch: string; repo?: string };
        void this.prSync.prForBranch(note.dir, note.branch, note.repo).then((url) => {
          if (url && !record.prs.includes(url) && !sessionLines(record.sessionId, "prs").includes(url)) {
            fs.appendFileSync(path.join(SESSIONS_DIR, `${record.sessionId}.prs`), `${url}\n`);
          }
        });
      }
    }
  }

  // A PR linked since the last timed refresh gets its chip now, not on the next tick.
  private lookUpNewPrs(records: SessionRecord[]): void {
    const urls = records.flatMap((record) => record.prs).filter((url) => !this.prByUrl.has(url) && !this.prsLookedUp.has(url));
    if (urls.length === 0) {
      return;
    }
    urls.forEach((url) => this.prsLookedUp.add(url));
    void this.prSync.summarize(urls).then((fresh) => {
      for (const [url, summary] of fresh) {
        this.prByUrl.set(url, summary);
      }
      this.savePrCache();
      this.refresh();
    });
  }

  // Every session in this window's scope, archived ones included, with a snippet around the first term.
  public async searchTranscripts(query: string): Promise<Map<string, string>> {
    const term = searchTerms(query)[0];
    const matches = await this.transcripts.search(transcriptRefs(this.cards), query);
    return new Map([...matches].map(([sessionId, text]) => [sessionId, snippet(text, term)]));
  }

  // Reads new transcript lines for sessions not archived, then refreshes once if token use moved.
  private scanUsage(): void {
    if (this.usageScan) {
      this.usageRescan = true;
      return;
    }
    const refs = [...transcriptRefs(this.cards.filter((card) => card.column !== "archived")), ...this.outsideThreads.values()];
    this.usageScan = this.transcripts.update(refs).then((changed) => {
      this.usageScan = undefined;
      if (changed || this.usageRescan) {
        this.usageRescan = false;
        this.refresh();
      }
    });
  }

  // `force` skips the shared cache, for the refresh button.
  public async refreshPrs(force = false): Promise<void> {
    const urls = new Set<string>();
    const { archived } = this.readBoardState();
    for (const record of this.readRecords().filter((record) => !isArchivedManually(record, archived[record.sessionId]))) {
      // A merged PR can't change, but a closed one can be reopened.
      for (const url of record.prs.filter((url) => this.prByUrl.get(url)?.state !== "MERGED")) {
        urls.add(url);
      }
    }
    if (!force) {
      // Another window may have looked these up since this window's last tick, so take its results.
      const fresh = Date.now() - this.prRefreshMs() + 5000;
      let oldest = Infinity;
      for (const [url, summary] of readPrCache()) {
        const syncedAt = Date.parse(summary.syncedAt);
        if (urls.has(url) && syncedAt > fresh) {
          this.prByUrl.set(url, summary);
          urls.delete(url);
          oldest = Math.min(oldest, syncedAt);
        }
      }
      if (urls.size === 0 && oldest < Infinity) {
        this.prsRefreshedAt = oldest;
        this.prsSynced.fire();
      }
    }
    if (urls.size > 0) {
      this.prsRefreshing = true;
      this.refresh();
      // A lookup that throws counts as every PR failing, so the board still redraws and stops the spinner.
      const fresh = await this.prSync
        .summarize([...urls], true)
        .catch((error: unknown) => {
          output.appendLine(`${new Date().toISOString()} PR lookup failed: ${error instanceof Error ? error.message : String(error)}`);
          return new Map<string, PrSummary>();
        })
        .finally(() => (this.prsRefreshing = false));
      const failed: string[] = [];
      for (const url of urls) {
        const summary = fresh.get(url);
        if (summary && !summary.error) {
          this.prByUrl.set(url, summary);
        } else {
          failed.push(`${url}: ${summary?.error ?? "gh unavailable"}`);
          if (!this.prByUrl.has(url) && summary) {
            this.prByUrl.set(url, summary);
          }
        }
      }
      this.prsRefreshedAt = Date.now();
      this.savePrCache();
      this.prsSynced.fire();
      if (failed.length > 0) {
        output.appendLine(`${new Date().toISOString()} PR lookup failed, kept last known state:\n  ${failed.join("\n  ")}`);
      }
    }
    this.refresh();
  }

  // Open PRs linked to Argus chats that aren't archived, with the chat that owns each.
  public chatPrs(): Array<{ chat: { sessionId: string; cwd: string; title?: string; open: boolean }; pr: PrSummary }> {
    const { archived } = this.readBoardState();
    const registry = this.readRegistry();
    return this.readRecords()
      .filter((record) => record.chat && !isArchivedManually(record, archived[record.sessionId]))
      .flatMap((record) =>
        record.prs.flatMap((url) => {
          const pr = this.prByUrl.get(url);
          const chat = { sessionId: record.sessionId, cwd: record.cwd, title: record.title, open: registry.has(record.sessionId) };
          return pr?.state === "OPEN" && !pr.error ? [{ chat, pr }] : [];
        })
      );
  }

  private saveTitle(sessionId: string, title: string, titleSource?: "user"): void {
    this.editRecord(sessionId, "title", (record) => {
      record.title = title;
      record.titleSource = titleSource ?? record.titleSource;
    });
  }

  private editRecord(sessionId: string, what: string, edit: (record: SessionRecord) => void): void {
    const file = path.join(SESSIONS_DIR, `${sessionId}.json`);
    try {
      const record = JSON.parse(fs.readFileSync(file, "utf8")) as SessionRecord;
      edit(record);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
      replaceFileSync(tmp, file);
    } catch (error) {
      output.appendLine(`Argus: could not save ${what} for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  public rename(sessionId: string, title: string): void {
    this.saveTitle(sessionId, title.slice(0, 120), "user");
    this.refresh();
  }

  // Also dismisses the chat's own interruption, which only matters for a project thread.
  public markRead(sessionId: string): void {
    this.dismissInterrupted([sessionId]);
    this.mutateBoardState((state) => {
      state.readAt[sessionId] = Date.now();
    });
  }

  // Kept in the session record, whose folder every window watches. The threads stay interrupted, but no longer need the user.
  public dismissInterrupted(sessionIds: Iterable<string>): void {
    for (const card of this.cardsFor(sessionIds)) {
      if (threadReason(card) === "interrupted" && !isDismissed(card.record)) {
        this.editRecord(card.record.sessionId, "dismissal", (record) => (record.interruptDismissedAt = Date.now()));
      }
    }
  }

  // Focusing a chat marks it read, but a reply that lands while the chat is already in front fires no focus event.
  private markSeenRead(): boolean {
    const ids = this.markingSeen ? [] : seenReplies(this.cards, this.isViewing);
    if (ids.length === 0) {
      return false;
    }
    this.markingSeen = true;
    try {
      this.mutateBoardState((state) => {
        for (const sessionId of ids) {
          state.readAt[sessionId] = Date.now();
        }
      });
    } finally {
      this.markingSeen = false;
    }
    return true;
  }

  public setArchived(sessionId: string, archived: boolean): void {
    this.setArchivedMany([sessionId], archived);
  }

  public setArchivedMany(sessionIds: readonly string[], archived: boolean): void {
    this.mutateBoardState((state) => {
      for (const sessionId of sessionIds) {
        if (archived) {
          state.archived[sessionId] = Date.now();
        } else {
          delete state.archived[sessionId];
          state.readAt[sessionId] = Date.now();
        }
      }
    });
  }

  public dispose(): void {
    this.focusListener?.dispose();
    for (const listener of this.scopeListeners) {
      listener.dispose();
    }
    for (const watcher of this.watchers) {
      watcher.close();
    }
    if (this.debounce) {
      clearTimeout(this.debounce);
    }
    if (this.prTimer) {
      clearInterval(this.prTimer);
    }
    if (this.retentionTimer) {
      clearInterval(this.retentionTimer);
    }
    this.emitter.dispose();
    this.prsSynced.dispose();
  }

  private toCard(
    record: SessionRecord,
    registry: RegistryEntry | undefined,
    state: SessionBoardState
  ): SessionCard | undefined {
    const prs = record.prs.map((url) => this.prByUrl.get(url)).filter((pr): pr is PrSummary => Boolean(pr));
    const open = Boolean(registry);
    const read = (state.readAt[record.sessionId] ?? 0) >= record.stateSince;
    const archivedManually = isArchivedManually(record, state.archived[record.sessionId]);
    const { repo, worktree } = describeCwd(record.cwd);
    const interrupted = isInterrupted(record, registry);
    const agents = registry && record.transcriptPath ? readBackgroundAgents(record.transcriptPath, record.sessionId, registry.startedAt ?? 0) : undefined;
    const timers = registry && record.transcriptPath ? withAgentTimers(this.transcripts.timers(record.transcriptPath, registry.startedAt ?? 0), agents) : [];
    const column = columnFor(record, registry, prs, read, archivedManually, interrupted, timers.length > 0);
    if (!column) {
      return undefined;
    }

    return {
      record,
      repo,
      worktree,
      open,
      name: registry?.name,
      read,
      interrupted,
      archivedManually,
      prs,
      column,
      needsYouRank: column === "needs-you" ? needsYouRank(record, interrupted) : undefined,
      usage: record.transcriptPath ? this.transcripts.usage({ sessionId: record.sessionId, transcriptPath: record.transcriptPath }) : undefined,
      timers,
      agents: agents?.length ? agents : undefined
    };
  }

  private readRecords(): SessionRecord[] {
    return readJsonDir<SessionRecord & { cardId?: string }>(SESSIONS_DIR)
      .filter((record) => typeof record.sessionId === "string")
      .map((record) => {
        // Legacy field from before plugin links existed.
        if (record.cardId && !record.links?.kanban) {
          record.links = { ...(record.links ?? {}), kanban: record.cardId };
        }
        delete record.cardId;
        record.prs = [...new Set([...record.prs, ...sessionLines(record.sessionId, "prs")])];
        return record;
      });
  }

  public retentionDays(): number {
    return Math.max(1, vscode.workspace.getConfiguration("argus").get<number>("sessions.retentionDays", 30));
  }

  // Deletes record files of archived sessions that are not open, argus.sessions.retentionDays after they were
  // archived. Runs at startup and hourly.
  private cleanupOldSessions(): void {
    const registry = this.readRegistry();
    const { archived } = this.readBoardState();
    const cutoff = Date.now() - this.retentionDays() * 86_400_000;
    let files: string[];
    try {
      files = fs.readdirSync(SESSIONS_DIR).filter((file) => file.endsWith(".json"));
    } catch {
      return;
    }
    const removed = new Set<string>();
    for (const file of files) {
      const sessionId = file.replace(/\.json$/, "");
      if (registry.has(sessionId)) {
        continue;
      }
      const full = path.join(SESSIONS_DIR, file);
      try {
        const record = JSON.parse(fs.readFileSync(full, "utf8")) as SessionRecord;
        if (isArchiveExpired(record, archived[sessionId], cutoff)) {
          fs.rmSync(full, { force: true });
          fs.rmSync(path.join(SESSIONS_DIR, `${sessionId}.prs`), { force: true });
          fs.rmSync(path.join(SESSIONS_DIR, `${sessionId}.pr-branches`), { force: true });
          removed.add(sessionId);
        }
      } catch {
        // Unreadable record; leave it rather than guess.
      }
    }
    if (Object.keys(this.readBoardState().groupOf).some((id) => removed.has(id))) {
      this.mutateBoardState((state) => {
        state.groupOf = pruneGroups(state.groupOf, removed);
      });
    }
  }

  private readRegistry(): Map<string, RegistryEntry> {
    const map = new Map<string, RegistryEntry>();
    for (const entry of readJsonDir<RegistryEntry>(REGISTRY_DIR)) {
      if (entry.sessionId && isAlive(entry.pid)) {
        map.set(entry.sessionId, entry);
      }
    }
    return withLiveChats(map, this.liveChats(), process.pid);
  }

  // Only PRs still linked from a session, so the file doesn't grow forever.
  private savePrCache(): void {
    const linked = new Set(this.readRecords().flatMap((record) => record.prs));
    const prs = Object.fromEntries([...this.prByUrl].filter(([url, summary]) => linked.has(url) && !summary.error).map(([url, summary]) => [url, { ...summary, checks: cachedChecks(summary.checks) }]));
    try {
      const tmp = `${PR_CACHE_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(prs));
      replaceFileSync(tmp, PR_CACHE_FILE);
    } catch (error) {
      output.appendLine(`Argus: could not save PR cache: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private readBoardState(): SessionBoardState {
    try {
      const parsed = JSON.parse(fs.readFileSync(BOARD_STATE_FILE, "utf8")) as Partial<SessionBoardState>;
      return { archived: parsed.archived ?? {}, readAt: parsed.readAt ?? {}, groupOf: parsed.groupOf ?? {} };
    } catch {
      return { archived: {}, readAt: {}, groupOf: {} };
    }
  }

  private mutateBoardState(mutator: (state: SessionBoardState) => void): void {
    const state = this.readBoardState();
    mutator(state);
    fs.mkdirSync(ARGUS_DIR, { recursive: true });
    fs.writeFileSync(BOARD_STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
    this.refresh();
  }

  private scheduleRefresh(): void {
    if (this.debounce) {
      clearTimeout(this.debounce);
    }
    this.debounce = setTimeout(() => this.refresh(), 300);
  }

  private prRefreshMs(): number {
    return Math.max(1, vscode.workspace.getConfiguration("argus").get<number>("sessions.prRefreshMinutes", 1)) * 60_000;
  }
}

function transcriptRefs(cards: SessionCard[]): TranscriptRef[] {
  return cards.flatMap((card) => (card.record.transcriptPath ? [{ sessionId: card.record.sessionId, transcriptPath: card.record.transcriptPath }] : []));
}

// Lines the hook appends to `<id>.<suffix>`: `prs` holds PRs a session's sub-agents and workflow agents opened,
// `pr-branches` the branches of PRs to look up. The part after the last newline is a line still being written.
function sessionLines(sessionId: string, suffix: "prs" | "pr-branches"): string[] {
  try {
    return fs.readFileSync(path.join(SESSIONS_DIR, `${sessionId}.${suffix}`), "utf8").split("\n").slice(0, -1);
  } catch {
    return [];
  }
}

function readJsonDir<T>(dir: string): T[] {
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((file) => file.endsWith(".json"));
  } catch {
    return [];
  }
  const items: T[] = [];
  for (const file of files) {
    try {
      items.push(JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as T);
    } catch (error) {
      console.warn(`Argus: could not read ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return items;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function formatElapsed(sinceMs: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - sinceMs) / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ${minutes % 60}m`;
  }
  return `${Math.floor(hours / 24)}d`;
}

export async function renameSessionPrompt(store: SessionStore, sessionId: string): Promise<void> {
  const card = store.getCards().find((candidate) => candidate.record.sessionId === sessionId);
  if (!card) {
    return;
  }
  const title = await vscode.window.showInputBox({
    title: "Rename chat",
    value: card.record.title ?? "",
    validateInput: (value) => (value.trim() ? undefined : "Title is required")
  });
  if (title !== undefined) {
    store.rename(sessionId, title.trim());
  }
}

// Last synced PR states, so cards show their chips on startup before the first gh lookup finishes.
function readPrCache(): Map<string, PrSummary> {
  try {
    return new Map(Object.entries(JSON.parse(fs.readFileSync(PR_CACHE_FILE, "utf8")) as Record<string, PrSummary>));
  } catch {
    return new Map();
  }
}

// Cards only show failing counts and running/passing, so keep every failing check and one of each other kind.
function cachedChecks(checks: PrCheck[]): PrCheck[] {
  const failing = checks.filter((check) => check.conclusion && !["SUCCESS", "SKIPPED", "NEUTRAL"].includes(check.conclusion));
  const running = checks.find((check) => !check.conclusion && check.status !== "COMPLETED");
  const passing = checks.find((check) => !failing.includes(check) && check !== running);
  return [...failing, ...(running ? [running] : []), ...(passing ? [passing] : [])];
}
