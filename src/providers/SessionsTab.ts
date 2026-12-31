import * as vscode from "vscode";
import { ArgusTab, SessionCard, SessionChip, TabHandle } from "../types";
import { ArchiveCleanupRegistry, archiveManyWithCleanup } from "../services/archiveSession";
import { SessionChipsRegistry } from "../api";
import type { ChatLoader } from "../chat/loader";
import type { ChatHost } from "../chat/types";
import { answeredInput, toWirePending, type WirePending } from "../chat/pendingWire";
import { newChat } from "../services/openSession";
import { renameSessionPrompt, SessionStore } from "../services/SessionStore";
import type { Board } from "../services/projectThreads";
import type { TrackingMonitor } from "../services/TrackingMonitor";

interface WireChip {
  text: string;
  tooltip?: string;
}

interface WireSessionCard extends SessionCard {
  chips: WireChip[];
  project?: string;
  pending?: WirePending[];
}

type FromWebview =
  | { type: "ready" }
  | { type: "newChat" }
  | { type: "refreshSessions" }
  | { type: "markSessionRead"; sessionId: string }
  | { type: "renameSession"; sessionId: string }
  | { type: "archiveSession"; sessionId: string }
  | { type: "unarchiveSession"; sessionId: string }
  | { type: "archiveSessions"; sessionIds: string[] }
  | { type: "unarchiveSessions"; sessionIds: string[] }
  | { type: "moveToProject"; sessionIds: string[] }
  | { type: "chipClick"; sessionId: string; index: number }
  | { type: "search"; query: string }
  | { type: "chatRespond"; sessionId: string; id: string; decision: "allow" | "always" | "deny"; answers?: unknown }
  | { type: "openGrid"; sessionIds: string[]; groupId?: string }
  | { type: "setUpTracking" }
  | { type: "restartChats" };

// The built-in Sessions tab: registered through the same registerTab API a plugin uses (order 0), so it gets
// no special treatment from ControlCenter beyond going first.
export function createSessionsTab(
  extensionUri: vscode.Uri,
  sessions: SessionStore,
  chips: SessionChipsRegistry,
  archiveCleanup: ArchiveCleanupRegistry,
  chat: ChatLoader,
  tracking: TrackingMonitor,
  projectOf: (sessionId: string) => string | undefined,
  board: () => Board<SessionCard>,
  markRead: (sessionId: string) => void,
  unclaimed: <T extends SessionCard>(cards: readonly T[]) => T[],
  onDidChangeClaims: vscode.Event<void>
): { tab: ArgusTab; attach(handle: TabHandle): void; disposables: vscode.Disposable[] } {
  let handle: TabHandle | undefined;

  const push = () => {
    if (!handle) {
      return;
    }
    const { cards, needsYou } = board();
    const host = chat.host;
    const wire: WireSessionCard[] = unclaimed(cards).map((card) => {
      const pending = host?.isChatSession(card.record.sessionId) ? host.pendingFor(card.record.sessionId).map(toWirePending) : [];
      return {
        ...card,
        project: projectOf(card.record.sessionId),
        chips: chips.chipsFor(card).map((chip) => ({ text: chip.text, tooltip: chip.tooltip })),
        pending: pending.length ? pending : undefined
      };
    });
    const groups = (host ? sessions.getGroups() : []).map((group) => ({
      id: group.id,
      members: group.members.map((member) => member.record.sessionId),
      column: group.column,
      summary: group.summary
    }));
    handle.post({ type: "sessions", cards: wire, groups, refreshedAt: sessions.prsRefreshedAt, refreshing: sessions.prsRefreshing, archiving: [...archiveCleanup.archiving], chat: Boolean(host), tracking: tracking.message, handover: host?.handover(), projects: vscode.workspace.getConfiguration("argus").get("projects.enabled", false) });
    handle.setBadge(needsYou.length || undefined);
  };

  const listen = (host: ChatHost | undefined) => (host ? [host.onDidChangePending(() => push()), host.onDidChangeHandover(() => push())] : []);
  let hostListeners = listen(chat.host);
  const disposables: vscode.Disposable[] = [
    sessions.onDidChange(() => push()),
    vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("argus.projects.enabled") && push()),
    archiveCleanup.onDidChangeArchiving(() => push()),
    tracking.onDidChange(() => push()),
    chips.onDidRefresh(() => push()),
    onDidChangeClaims(() => push()),
    chat.onDidChange((host) => {
      hostListeners.forEach((listener) => listener.dispose());
      hostListeners = listen(host);
      push();
    }),
    { dispose: () => hostListeners.forEach((listener) => listener.dispose()) }
  ];

  const findCard = (sessionId: string): SessionCard | undefined => sessions.getCards().find((candidate) => candidate.record.sessionId === sessionId);

  const tab: ArgusTab = {
    id: "sessions",
    title: "Sessions",
    order: 0,
    script: vscode.Uri.joinPath(extensionUri, "media", "sessions.js"),
    onMessage: async (message: unknown) => {
      const msg = message as FromWebview;
      switch (msg.type) {
        case "ready":
          push();
          return;
        case "newChat":
          await newChat();
          return;
        case "restartChats":
          await chat.host?.restartChats();
          return;
        case "setUpTracking":
          await vscode.commands.executeCommand("argus.sessions.installHooks");
          return;
        case "refreshSessions":
          await sessions.refreshPrs(true);
          return;
        case "markSessionRead":
          markRead(msg.sessionId);
          return;
        case "renameSession":
          await renameSessionPrompt(sessions, msg.sessionId);
          return;
        case "archiveSession":
        case "archiveSessions": {
          const ids = (msg.type === "archiveSession" ? [msg.sessionId] : Array.isArray(msg.sessionIds) ? msg.sessionIds : []).filter((id): id is string => typeof id === "string");
          await archiveManyWithCleanup(sessions, archiveCleanup, ids);
          return;
        }
        case "unarchiveSessions":
          sessions.setArchivedMany(Array.isArray(msg.sessionIds) ? msg.sessionIds.filter((id) => typeof id === "string") : [], false);
          return;
        case "moveToProject":
          await vscode.commands.executeCommand("argus.projects.moveToProject", Array.isArray(msg.sessionIds) ? msg.sessionIds : []);
          return;
        case "unarchiveSession":
          sessions.setArchived(msg.sessionId, false);
          return;
        case "search": {
          const matches = await sessions.searchTranscripts(msg.query);
          handle?.post({ type: "searchResults", query: msg.query, matches: Object.fromEntries(matches) });
          return;
        }
        case "chatRespond": {
          const request = chat.host?.pendingFor(msg.sessionId).find((entry) => entry.id === msg.id);
          if (!chat.host || !request) {
            return;
          }
          if (msg.decision === "deny") {
            chat.host.respond(msg.sessionId, msg.id, { behavior: "deny", message: "Denied from the Argus board" });
            return;
          }
          const updatedInput = request.toolName === "AskUserQuestion" ? answeredInput(request.input, msg.answers) : undefined;
          if (request.toolName === "AskUserQuestion" && !updatedInput) {
            return;
          }
          chat.host.respond(msg.sessionId, msg.id, { behavior: "allow", always: msg.decision === "always" || undefined, updatedInput });
          return;
        }
        case "openGrid": {
          const ids = Array.isArray(msg.sessionIds) ? msg.sessionIds.filter((id): id is string => typeof id === "string") : [];
          if (ids.length > 0) {
            chat.host?.openGrid(ids, typeof msg.groupId === "string" ? msg.groupId : undefined);
          }
          return;
        }
        case "chipClick": {
          const card = findCard(msg.sessionId);
          if (!card) {
            return;
          }
          const resolved: SessionChip[] = chips.chipsFor(card);
          const chip = resolved[msg.index];
          if (chip?.command) {
            await vscode.commands.executeCommand(chip.command.command, ...(chip.command.arguments ?? []));
          }
          return;
        }
        default:
          return;
      }
    }
  };

  return {
    tab,
    attach(h: TabHandle) {
      handle = h;
      push();
    },
    disposables
  };
}
