import { spawn } from "child_process";
import { createHash, randomBytes } from "crypto";
import * as fs from "fs";
import * as net from "net";
import * as path from "path";
import { isNewerBuild, type BuildStamp } from "../../src/chat/buildOrder";
import { recordNewestScript } from "../../src/chat/daemonBuild";
import { daemonPaths } from "../../src/chat/daemonPaths";
import { DAEMON_PROTOCOL, QUERY_UNSUPPORTED, SESSION_METHODS, encodeFrame, frameReader, type ClientFrame, type DaemonFrame, type HelloResult, type OpenOptions } from "../../src/chat/daemonProtocol";
import { killProcessTree } from "../../src/chat/processTree";
import { hasTranscript } from "../host/restore";
import { BUILD_VERSION } from "../buildVersion";
import { projectOfSession, readThread } from "../../src/services/argusProjects";
import { activityMessage, hasEvents, newActivity, pruneSeen, type PrActivity, type PrActivitySeen } from "../../src/services/prActivity";
import { replaceFileSync } from "../../src/services/paths";
import { AgentSession } from "./AgentSession";
import { projectThreads, reportBody, reportMessage, sessionOptions, shouldReport, threadPromptsFor, withholdsText } from "./projects";

const EXIT_GRACE_MS = 10_000;
const MAX_LOG_BYTES = 5 * 1024 * 1024;

interface Client {
  socket: net.Socket;
  authed: boolean;
  sessions: Set<string>;
}

interface Entry {
  session: AgentSession;
  options: OpenOptions;
  idleMinutes: number;
  subscribers: Set<Client>;
  lastState: string;
  idleTimer?: NodeJS.Timeout;
  // Started by a project tool and never opened by a window.
  detached?: boolean;
}

const paths = daemonPaths();
const clients = new Set<Client>();
const entries = new Map<string, Entry>();
// What a closed session was last opened with, so a background reopen keeps the user's permission mode, effort and folders.
const closedOptions = new Map<string, OpenOptions>();
const token = randomBytes(32).toString("hex");
const build = createHash("sha1").update(fs.readFileSync(__filename)).digest("hex");
const builtAt = fs.statSync(__filename).mtimeMs;
let exitTimer: NodeJS.Timeout | undefined;
let nextScript: string | undefined;
let nextExecutable: string | undefined;
let next: BuildStamp | undefined;
const own: BuildStamp = { version: BUILD_VERSION, builtAt };
let server: net.Server | undefined;

function log(line: string): void {
  try {
    fs.appendFileSync(paths.log, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // Logging must never take the daemon down.
  }
}

function send(client: Client, frame: DaemonFrame): void {
  if (!client.socket.destroyed) {
    client.socket.write(encodeFrame(frame));
  }
}

const broadcastLog = (line: string): void => {
  log(line);
  for (const client of clients) {
    if (client.authed) {
      send(client, { event: "log", line });
    }
  }
};

let shuttingDown = false;

function shutdown(code: number): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  // A chat that's still working, or has background tasks, is being cut off: its Claude Code process and whatever
  // that started would otherwise outlive this process.
  const busy = [...entries.values()].filter((entry) => !entry.session.stoppable).map((entry) => entry.session.sessionId);
  for (const entry of entries.values()) {
    entry.session.dispose();
  }
  entries.clear();
  for (const client of clients) {
    client.socket.end();
  }
  server?.close();
  fs.rmSync(paths.info, { force: true });
  if (process.platform !== "win32") {
    fs.rmSync(paths.socket, { force: true });
  }
  const stopChildren = busy.length > 0 ? killProcessTree(process.pid, { keepRoot: true }) : Promise.resolve();
  if (busy.length > 0) {
    log(`stopping the processes of ${busy.join(", ")}`);
  }
  void stopChildren
    .catch((error: unknown) => log(`couldn't stop child processes: ${error instanceof Error ? error.message : String(error)}`))
    .then(() => {
      // Started here rather than by the windows, whose race to spawn could bring back an older build. Started after
      // the children are stopped, so it isn't one of them.
      if (nextScript) {
        spawn(nextExecutable ?? process.execPath, [nextScript], { detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } }).unref();
      }
      log(`exit ${code}`);
      setTimeout(() => process.exit(code), 200);
    });
}

function checkExit(): void {
  clearTimeout(exitTimer);
  exitTimer = undefined;
  if (entries.size === 0 && clients.size === 0) {
    exitTimer = setTimeout(() => shutdown(0), EXIT_GRACE_MS);
  }
}

function checkRestart(): void {
  // A thread no window ever opened, waiting on a prompt nobody sees, can't hold the restart unless it has a queued message or a background task to lose.
  const restartable = (entry: Entry) =>
    entry.session.stoppable || (entry.detached && entry.subscribers.size === 0 && entry.session.meta.status === "needs-you" && entry.session.queued().length === 0 && entry.session.runningBackgroundTasks === 0);
  if (nextScript && [...entries.values()].every(restartable)) {
    log("restarting: every session is idle");
    shutdown(0);
  }
}

function forEach(entry: Entry, frame: DaemonFrame): void {
  for (const client of entry.subscribers) {
    send(client, frame);
  }
}

function closeSession(entry: Entry, failed = false): void {
  const { sessionId } = entry.session;
  clearTimeout(entry.idleTimer);
  const { meta } = entry.session;
  reportBack(entry, "stopped");
  if (!failed) {
    closedOptions.set(sessionId, { ...entry.options, model: meta.model, effort: meta.effort, permissionMode: meta.permissionMode, additionalDirectories: entry.session.additionalDirectories, resume: true });
  }
  entry.session.dispose();
  entries.delete(sessionId);
  for (const client of entry.subscribers) {
    client.sessions.delete(sessionId);
  }
  forEach(entry, { event: "closed", sessionId });
  checkExit();
}

function checkIdle(entry: Entry): void {
  clearTimeout(entry.idleTimer);
  if (entry.subscribers.size > 0 || !entries.has(entry.session.sessionId) || !entry.session.stoppable) {
    return;
  }
  const wait = entry.session.meta.statusSince + entry.idleMinutes * 60_000 - Date.now();
  if (wait <= 0) {
    log(`idle stop ${entry.session.sessionId}`);
    closeSession(entry);
  } else {
    entry.idleTimer = setTimeout(() => checkIdle(entry), wait);
  }
}

function unsubscribe(client: Client, sessionId: string): void {
  client.sessions.delete(sessionId);
  const entry = entries.get(sessionId);
  if (entry) {
    entry.subscribers.delete(client);
    checkIdle(entry);
  }
}

function createEntry(options: OpenOptions): Entry {
  const { sessionId } = options;
  const entry: Entry = {
    session: new AgentSession({ ...options, log: broadcastLog, refreshPanel: (kind) => forEach(entry, { event: "refreshPanel", sessionId, kind }), newAgent: (request) => {
      const [client] = entry.subscribers;
      if (client) {
        send(client, { event: "newAgent", sessionId, request });
      }
      return Boolean(client);
    }, threads: projectThreads(options, { live: (id) => entries.get(id)?.session, open: openDetached }, () => projectOfSession(sessionId)?.project) }),
    options,
    idleMinutes: options.idleMinutes,
    subscribers: new Set(),
    lastState: ""
  };
  entry.session.onMessage((message) => {
    const state = entry.session.state();
    const json = JSON.stringify(state);
    forEach(entry, { event: "message", sessionId, message, state: json === entry.lastState ? undefined : state });
    entry.lastState = json;
    if (message.type === "meta") {
      reportBack(entry, "meta");
      checkIdle(entry);
      checkRestart();
    } else if (message.type === "sdk" && message.message.type === "result") {
      reportBack(entry, "result");
    } else if (message.type === "permission" || message.type === "permissionResolved") {
      pushThreadPrompts(sessionId);
    }
  });
  entries.set(sessionId, entry);
  log(`open ${sessionId} cwd=${options.cwd}`);
  return entry;
}

function threadPrompts(conversationId: string) {
  const sessions = [...entries.values()].map(({ session }) => ({ sessionId: session.sessionId, title: session.meta.title, pending: session.pendingRequests() }));
  return threadPromptsFor(conversationId, sessions, (id) => projectOfSession(id));
}

// A thread's prompts also show in its project conversation, so the user can answer them there.
function pushThreadPrompts(threadId: string): void {
  const membership = projectOfSession(threadId);
  const target = membership?.role === "thread" ? membership.project.conversationSessionId : undefined;
  const conversation = target ? entries.get(target) : undefined;
  if (target && conversation) {
    forEach(conversation, { event: "message", sessionId: target, message: { type: "threadPrompts", sessionId: target, prompts: threadPrompts(target) } });
  }
}

// Runs here because every window with the chat open sees its turns end, so a window would report once each, or never with none.
function reportBack(entry: Entry, trigger: "meta" | "result" | "stopped"): void {
  const { session } = entry;
  const status = trigger === "stopped" ? "ended" : session.meta.status;
  const membership = projectOfSession(session.sessionId);
  const thread = membership?.role === "thread" ? readThread(membership.project.id, session.sessionId) : undefined;
  const state = { reportTurn: session.reportTurn, status, backgroundTasks: session.runningBackgroundTasks, turnsOpen: session.openTurns, turnEnded: trigger === "result" };
  if (!membership || !thread || !shouldReport(state)) {
    if (thread && state.reportTurn && trigger === "result") {
      log(`report held ${session.sessionId}: status=${status} backgroundTasks=${state.backgroundTasks} turnsOpen=${state.turnsOpen}`);
    }
    return;
  }
  const { project } = membership;
  // The report stays owed (reportTurn is kept) and goes out when this thread's next turn ends after a resume.
  if (project.paused) {
    return;
  }
  const target = project.conversationSessionId;
  const cwd = project.conversationCwd ?? project.folders[0];
  if (!target || !cwd) {
    return;
  }
  try {
    const conversation = entries.get(target)?.session ?? openDetached(closedOptions.get(target) ?? sessionOptions(entry.options, target, cwd, true, { title: `${project.name} conversation`, model: project.conversationModel }));
    const body = reportBody({ status, text: session.turnReply, error: session.meta.error });
    const report = reportMessage(session.sessionId, session.meta.title ?? thread.title ?? "Untitled", body, session.meta.permissionMode, conversation.meta.permissionMode);
    conversation.send(report.text, [], report.origin);
    session.reportTurn = false;
    log(`report ${session.sessionId} to ${target} after ${trigger}`);
  } catch (error) {
    log(`report ${session.sessionId} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function startEntry(options: OpenOptions): Entry {
  const existing = entries.get(options.sessionId);
  const entry = existing ?? createEntry({ ...options, resume: options.resume && hasTranscript(options.sessionId) });
  try {
    entry.session.start();
  } catch (error) {
    // Kept, it would answer every later open with this open's options (e.g. a claude path that wasn't found) and
    // its first history load, so the chat could never start or show turns written since.
    if (!existing) {
      closeSession(entry, true);
    }
    throw error;
  }
  clearTimeout(exitTimer);
  return entry;
}

// Starts a session for a project thread with no window attached; the idle rule stops it once it's done.
function openDetached(options: OpenOptions): AgentSession {
  const fresh = !entries.has(options.sessionId);
  const entry = startEntry(options);
  entry.detached ||= fresh;
  return entry.session;
}

// Runs here, not in each window, so a PR synced by two windows is still sent once.
function prActivity(options: OpenOptions, activity: PrActivity): boolean {
  let seen: Record<string, PrActivitySeen> = {};
  try {
    seen = JSON.parse(fs.readFileSync(paths.prActivity, "utf8")) as Record<string, PrActivitySeen>;
  } catch {
    // First run, or a file this build can't read: start again.
  }
  const key = `${options.sessionId} ${activity.key}`;
  const { events, next } = newActivity(seen[key], activity, Date.now());
  if (hasEvents(events)) {
    const session = entries.get(options.sessionId)?.session ?? openDetached(closedOptions.get(options.sessionId) ?? options);
    // Comment authors are people outside the chat, so they count as a sender with permission prompts.
    session.send(activityMessage(activity, events, withholdsText("default", session.meta.permissionMode)), [], { kind: "task-notification" });
    log(`pr activity ${activity.key} to ${options.sessionId}: ${events.comments.length} comments${events.conflict ? ", conflict" : ""}`);
  }
  const tmp = `${paths.prActivity}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(pruneSeen({ ...seen, [key]: next }, Date.now())));
  replaceFileSync(tmp, paths.prActivity);
  return hasEvents(events);
}

function sessionOf(sessionId: string): AgentSession {
  const entry = entries.get(sessionId);
  if (!entry) {
    throw new Error(`No session ${sessionId}`);
  }
  return entry.session;
}

async function handle(client: Client, frame: ClientFrame): Promise<unknown> {
  switch (frame.op) {
    case "hello": {
      if (frame.token !== token) {
        throw new Error("Bad token");
      }
      // A newer build takes over once every chat is idle, so no turn is cut off.
      const offered: BuildStamp = { version: frame.version, builtAt: frame.builtAt };
      if (frame.build !== build && isNewerBuild(offered, own) && (!next || isNewerBuild(offered, next))) {
        nextScript = frame.script;
        nextExecutable = frame.executable;
        next = offered;
        try {
          recordNewestScript(paths.newest, { ...offered, script: frame.script, executable: frame.executable });
        } catch (error) {
          log(`couldn't record the newest script: ${error instanceof Error ? error.message : String(error)}`);
        }
        setImmediate(checkRestart);
      }
      if (frame.restart && isNewerBuild(offered, own)) {
        log("restarting: a window asked to restart now");
        setImmediate(() => shutdown(0));
      }
      client.authed = frame.protocol === DAEMON_PROTOCOL;
      return { protocol: DAEMON_PROTOCOL, build, builtAt, version: BUILD_VERSION, sessions: [...entries.keys()] } satisfies HelloResult;
    }
    case "open": {
      // A window reopening after a restart can't tell whether the chat ever sent a message.
      const entry = startEntry(frame.options);
      entry.idleMinutes = frame.options.idleMinutes;
      entry.detached = false;
      entry.subscribers.add(client);
      client.sessions.add(frame.options.sessionId);
      clearTimeout(entry.idleTimer);
      const state = entry.session.state();
      entry.lastState = JSON.stringify(state);
      return { ...state, threadPrompts: threadPrompts(frame.options.sessionId) };
    }
    case "detach":
      unsubscribe(client, frame.sessionId);
      return undefined;
    case "stop": {
      const entry = entries.get(frame.sessionId);
      if (entry) {
        log(`stop ${frame.sessionId}`);
        closeSession(entry);
      }
      return undefined;
    }
    case "call": {
      if (!(SESSION_METHODS as readonly string[]).includes(frame.method)) {
        throw new Error(`Unknown method ${frame.method}`);
      }
      const session = sessionOf(frame.sessionId);
      try {
        return await (session[frame.method] as (...args: unknown[]) => unknown).apply(session, frame.args);
      } catch (error) {
        session.noteError(error);
        throw error;
      }
    }
    case "query": {
      const session = sessionOf(frame.sessionId);
      const active = session.activeQuery as unknown as Record<string, unknown> | undefined;
      const method = active?.[frame.method];
      if (typeof method !== "function") {
        throw new Error(QUERY_UNSUPPORTED);
      }
      try {
        return await method.apply(active, frame.args);
      } catch (error) {
        session.noteError(error);
        throw error;
      }
    }
    case "shell": {
      if (frame.method !== "run" && frame.method !== "act") {
        throw new Error(`Unknown shell method ${String(frame.method)}`);
      }
      const shell = sessionOf(frame.sessionId).shell;
      return await (shell[frame.method] as (...args: unknown[]) => unknown).apply(shell, frame.args);
    }
    case "list":
      return [...entries.keys()];
    case "busy":
      return [...entries.values()].filter((entry) => !entry.session.stoppable).map((entry) => entry.session.sessionId);
    case "prActivity":
      return prActivity(frame.options, frame.activity);
    default:
      throw new Error(`Unknown op ${String((frame as { op?: unknown }).op)}`);
  }
}

async function onFrame(client: Client, raw: unknown): Promise<void> {
  const frame = raw as Partial<ClientFrame> | null;
  const id = typeof frame?.id === "number" ? frame.id : undefined;
  try {
    if (!frame || typeof frame.op !== "string" || id === undefined) {
      throw new Error("Malformed frame");
    }
    if (!client.authed && frame.op !== "hello") {
      throw new Error("hello required");
    }
    send(client, { id, ok: true, result: await handle(client, frame as ClientFrame) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`${frame?.op ?? "?"} failed: ${message}`);
    if (id !== undefined) {
      send(client, { id, ok: false, error: message });
    }
    if (!client.authed) {
      client.socket.end();
    }
  }
}

function onConnection(socket: net.Socket): void {
  const client: Client = { socket, authed: false, sessions: new Set() };
  clients.add(client);
  clearTimeout(exitTimer);
  const read = frameReader((frame) => void onFrame(client, frame));
  socket.on("data", (chunk) => {
    try {
      read(chunk);
    } catch (error) {
      log(`bad frame: ${error instanceof Error ? error.message : String(error)}`);
      socket.destroy();
    }
  });
  socket.on("error", (error) => log(`socket error: ${error.message}`));
  socket.on("close", () => {
    clients.delete(client);
    for (const sessionId of [...client.sessions]) {
      unsubscribe(client, sessionId);
    }
    checkExit();
  });
}

function probe(): Promise<"alive" | "refused" | "absent"> {
  return new Promise((resolve) => {
    const socket = net.connect(paths.socket);
    socket.once("connect", () => {
      socket.destroy();
      resolve("alive");
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code === "ECONNREFUSED" ? "refused" : "absent"));
  });
}

export async function startDaemon(): Promise<void> {
  fs.mkdirSync(path.dirname(paths.log), { recursive: true });
  if (fs.existsSync(paths.log) && fs.statSync(paths.log).size > MAX_LOG_BYTES) {
    fs.rmSync(paths.log);
  }
  process.on("uncaughtException", (error) => log(`uncaught: ${error.stack ?? error.message}`));
  process.on("unhandledRejection", (reason) => log(`unhandled: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`));
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => shutdown(0));
  }

  const existing = await probe();
  if (existing === "alive") {
    process.exit(0);
  }
  if (existing === "refused" && process.platform !== "win32") {
    fs.rmSync(paths.socket, { force: true });
  }

  server = net.createServer(onConnection);
  server.on("error", (error: NodeJS.ErrnoException) => {
    log(`server error: ${error.message}`);
    process.exit(error.code === "EADDRINUSE" ? 0 : 1);
  });
  server.listen(paths.socket, () => {
    if (process.platform !== "win32") {
      fs.chmodSync(paths.socket, 0o600);
    }
    fs.writeFileSync(paths.info, JSON.stringify({ pid: process.pid, token, build, protocol: DAEMON_PROTOCOL, executable: process.execPath, electron: Boolean(process.versions.electron) }), { mode: 0o600 });
    log(`listening pid=${process.pid} build=${build}`);
    try {
      // Electron isn't recorded: every window has its own, and this one's may be replaced by an update.
      recordNewestScript(paths.newest, { ...own, script: __filename, executable: process.versions.electron ? undefined : process.execPath });
    } catch (error) {
      log(`couldn't record the newest script: ${error instanceof Error ? error.message : String(error)}`);
    }
    checkExit();
  });
}
