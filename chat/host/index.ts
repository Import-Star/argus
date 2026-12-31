import type { ActivateChat } from "../../src/chat/types";
import { ChatManager } from "./ChatManager";

export const activateChat: ActivateChat = (context, deps) => {
  const manager = new ChatManager(context, deps);
  return {
    open: (sessionId, prompt, column, options, draft) => manager.open(sessionId, prompt, column, options, draft),
    openInProject: (projectId) => manager.openInProject(projectId),
    openConversation: (projectId, prompt) => manager.openConversation(projectId, prompt),
    restartIfIdle: (sessionId) => manager.restartIfIdle(sessionId),
    daemonSessions: () => manager.daemonSessions(),
    interruptSession: (sessionId) => manager.interruptSession(sessionId),
    openGrid: (sessionIds, groupId) => manager.openGrid(sessionIds, groupId),
    review: (sessionId, target) => manager.review(sessionId, target),
    isChatSession: (sessionId) => manager.isChatSession(sessionId),
    isViewing: (sessionId) => manager.isViewing(sessionId),
    isPromptOnScreen: (sessionId) => manager.isPromptOnScreen(sessionId),
    pendingFor: (sessionId) => manager.pendingFor(sessionId),
    respond: (sessionId, id, decision) => manager.respond(sessionId, id, decision),
    send: (sessionId, text) => manager.send(sessionId, text),
    notifyPrActivity: (chat, activity) => manager.notifyPrActivity(chat, activity),
    closeSession: (sessionId) => manager.closeSession(sessionId),
    showSearch: () => manager.showSearch(),
    signIn: () => manager.signIn(),
    onDidChangePending: manager.onDidChangePending,
    handover: () => manager.handover,
    onDidChangeHandover: manager.onDidChangeHandover,
    restartChats: () => manager.restartChats(),
    loadModels: () => manager.loadModels(),
    dispose: () => manager.dispose()
  };
};
