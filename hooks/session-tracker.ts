import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

type SessionState = "idle" | "working" | "permission" | "question" | "done" | "ended";

interface SessionRecord {
  sessionId: string;
  cwd: string;
  transcriptPath?: string;
  startedAt: number;
  updatedAt: number;
  stateSince: number;
  lastMessageAt?: number;
  lastPromptAt?: number;
  state: SessionState;
  title?: string;
  titleSource?: "user" | "thread";
  titled?: boolean;
  lastPrompt?: string;
  pending?: string;
  lastMessage?: string;
  prs: string[];
  worktrees?: string[];
  // `git worktree add` paths that were not a worktree yet when the hook saw them, e.g. a background command
  pendingWorktrees?: { path: string; since: number }[];
  composeStacks?: ComposeStack[];
  links?: Record<string, string>;
  lastTool?: string;
  chat?: boolean;
  // When the main agent last wrote or edited a file, or opened a PR.
  producedAt?: number;
  // When the turn that was cut short began. Set when its session starts again, until it runs another turn.
  interruptedAt?: number;
  endReason?: string;
  subagents?: Record<string, string>;
}

// A `docker compose up/run/create` the session ran: the folder Compose records on its containers, and the project
// name when the command set one.
interface ComposeStack {
  dir: string;
  project?: string;
}

interface HookInput {
  session_id: string;
  hook_event_name: string;
  cwd?: string;
  transcript_path?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: { stdout?: string };
  notification_type?: string;
  last_assistant_message?: string;
  reason?: string;
  source?: string;
  agent_id?: string;
  agent_type?: string;
}

const DIR = path.join(os.homedir(), ".claude", "argus", "sessions");

// A session's first prompt may carry `[argus:<plugin>:<id>]` markers (sessions.start({ link })). Plugin ids are
// `[a-z0-9-]+`, item ids `[A-Za-z0-9_.-]+`. The legacy `[argus-card:<id>]` marker maps to `links.kanban`.
const MARKER_RE = /\[argus:([a-z0-9-]+):([A-Za-z0-9_.-]+)\]/g;
const LEGACY_CARD_MARKER = /\[argus-card:([A-Za-z0-9_]+)\]/g;

// `git worktree add` flags that take a value; every other flag stands alone
const WORKTREE_ADD_VALUE_FLAGS = new Set(["-b", "-B", "--reason"]);
const PENDING_WORKTREE_MS = 10 * 60_000;
// `docker compose` flags before the subcommand that take a value; every other flag stands alone
const COMPOSE_VALUE_FLAGS = new Set(["-f", "--file", "-p", "--project-name", "--project-directory", "--env-file", "--profile", "--ansi", "--progress", "--parallel"]);
const COMPOSE_CREATES = new Set(["up", "run", "create"]);

// Tools that leave something to look at afterwards, not only text in the chat.
const PRODUCING_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

const PR_URL = /https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+/g;

function readStdin(): string {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function load(sessionId: string): SessionRecord | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(DIR, `${sessionId}.json`), "utf8")) as SessionRecord;
  } catch {
    return undefined;
  }
}

function save(record: SessionRecord): void {
  fs.mkdirSync(DIR, { recursive: true });
  const target = path.join(DIR, `${record.sessionId}.json`);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
  // On Windows the rename fails while another process (the extension, a parallel hook) has the target open.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (error) {
      if (attempt >= 20) {
        fs.rmSync(tmp, { force: true });
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// Claude Code appends its current title every turn: `ai-title`, or `custom-title` once the chat is renamed or forked.
function chatTitle(transcriptPath: string | undefined): string | undefined {
  if (!transcriptPath) {
    return undefined;
  }
  try {
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, 1_048_576);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      const line = buffer
        .toString("utf8")
        .split("\n")
        .filter((text) => text.startsWith('{"type":"ai-title"') || text.startsWith('{"type":"custom-title"'))
        .at(-1);
      if (!line) {
        return undefined;
      }
      const entry = JSON.parse(line) as { aiTitle?: string; customTitle?: string };
      const title = entry.customTitle ?? entry.aiTitle;
      return title ? clip(title, 120) : undefined;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

function stripIdeTags(text: string): string {
  return text.replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "").trim();
}

// Windows and macOS file systems ignore case, and one folder arrives spelt differently: VS Code passes `c:\...`
// while git prints `C:/...`. Keep in step with pathKey in src/services/paths.ts.
function pathKey(folder: string): string {
  const resolved = path.resolve(folder);
  return process.platform === "win32" || process.platform === "darwin" ? resolved.toLowerCase() : resolved;
}

// Linked worktree root for a folder, or undefined when the folder is a main checkout or not in git.
function worktreeRoot(dir: string): string | undefined {
  try {
    // From a subfolder git prints the common dir relative to the folder as given and the git dir absolute, so
    // without absolute paths the two are spelt differently whenever the folder's case differs from the disk's.
    const out = execFileSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"]
    });
    const lines = out.trim().split(/\r?\n/);
    // Git before 2.31 echoes the unknown --path-format back as an extra line.
    if (lines.length !== 3) {
      return undefined;
    }
    const [top, gitDir, commonDir] = lines;
    return pathKey(gitDir) === pathKey(commonDir) ? undefined : path.resolve(top);
  } catch {
    return undefined;
  }
}

function linkWorktree(record: SessionRecord, dir: string | undefined): boolean {
  const root = dir ? worktreeRoot(dir) : undefined;
  if (root && !(record.worktrees ?? []).some((known) => pathKey(known) === pathKey(root))) {
    record.worktrees = [...(record.worktrees ?? []), root];
  }
  return Boolean(root);
}

function linkPendingWorktrees(record: SessionRecord, now: number): void {
  const pending = (record.pendingWorktrees ?? []).filter((item) => !linkWorktree(record, item.path) && now - item.since < PENDING_WORKTREE_MS);
  record.pendingWorktrees = pending.length > 0 ? pending : undefined;
}

// The folder and shell variables in effect at `index` of a command, after any earlier `cd` and `NAME=value`.
function shellContext(command: string, index: number, cwd: string): { cwd: string; vars: Map<string, string>; word: (value: string) => string } {
  const before = command.slice(0, index);
  for (const cd of before.matchAll(/(?:^|[;&|]\s*)cd\s+([^\s;&|]+)/g)) {
    cwd = path.resolve(cwd, cd[1].replace(/^["']|["']$/g, "").replace(/^~(?=$|[\\/])/, os.homedir()));
  }
  const vars = new Map<string, string>();
  for (const set of before.matchAll(/(?:^|[;&|]\s*)(?:export\s+)?([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s;&|]+)/g)) {
    vars.set(set[1], set[2].replace(/^["']|["']$/g, ""));
  }
  const word = (value: string): string =>
    value.replace(/^["']|["']$/g, "").replace(/\$\{?([A-Za-z_]\w*)\}?/g, (ref, name: string) => vars.get(name) ?? ref);
  return { cwd, vars, word };
}

function worktreeAddPath(command: string, cwd: string): string | undefined {
  const match = command.match(/\bgit\s+(?:-C\s+(\S+)\s+)?worktree\s+add\s+([^;&|]*)/);
  if (!match) {
    return undefined;
  }
  const { cwd: base, word } = shellContext(command, match.index ?? 0, cwd);
  const words = match[2].trim().split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    if (WORKTREE_ADD_VALUE_FLAGS.has(words[i])) {
      i++;
    } else if (!words[i].startsWith("-")) {
      return path.resolve(match[1] ? path.resolve(base, word(match[1])) : base, word(words[i]));
    }
  }
  return undefined;
}

function composeStack(command: string, cwd: string): ComposeStack | undefined {
  const match = command.match(/\bdocker(?:\s+compose|-compose)\s+([^;&|]*)/);
  if (!match) {
    return undefined;
  }
  const context = shellContext(command, match.index ?? 0, cwd);
  const flags = new Map<string, string>();
  const words = match[1].trim().split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const [flag, inline] = words[i].split(/=(.*)/);
    if (COMPOSE_VALUE_FLAGS.has(flag)) {
      const value = context.word(inline ?? words[++i] ?? "");
      // Compose takes its folder from the first -f file.
      if (!flags.has(flag)) {
        flags.set(flag, value);
      }
    } else if (!flag.startsWith("-")) {
      if (!COMPOSE_CREATES.has(flag)) {
        return undefined;
      }
      const file = flags.get("-f") ?? flags.get("--file");
      const projectDir = flags.get("--project-directory");
      const dir = projectDir ? path.resolve(context.cwd, projectDir) : file ? path.dirname(path.resolve(context.cwd, file)) : context.cwd;
      const project = flags.get("-p") ?? flags.get("--project-name") ?? context.vars.get("COMPOSE_PROJECT_NAME");
      return project ? { dir, project } : { dir };
    }
  }
  return undefined;
}

function toolSummary(name: string, input: Record<string, unknown> | undefined): string {
  const value = input?.command ?? input?.file_path ?? input?.url ?? input?.pattern ?? input?.skill ?? "";
  return clip(`${name} ${String(value)}`, 140);
}

function toolCall(name: string, input: Record<string, unknown> | undefined, cwd: string): string {
  const raw = String(input?.file_path ?? input?.command ?? input?.pattern ?? input?.url ?? input?.skill ?? input?.description ?? "");
  // Windows paths take either separator and ignore case, as in `C:\repo\a.ts` under a cwd of `c:\repo`.
  const flat = (text: string) => (process.platform === "win32" ? text.replace(/\//g, "\\").toLowerCase() : text);
  const arg = flat(raw).startsWith(`${flat(cwd)}${path.sep}`) ? raw.slice(cwd.length + 1) : raw;
  return clip(arg ? `${name}(${arg})` : name, 120);
}

function questionSummary(input: Record<string, unknown> | undefined): string {
  const questions = input?.questions;
  if (Array.isArray(questions) && questions.length > 0) {
    const first = questions[0] as { question?: string };
    return clip(first.question ?? "Question", 200);
  }
  return "Question";
}

function collectPrs(record: SessionRecord, ...sources: unknown[]): void {
  for (const source of sources) {
    const text = typeof source === "string" ? source : JSON.stringify(source ?? "");
    for (const url of text.match(PR_URL) ?? []) {
      if (!record.prs.includes(url)) {
        record.prs.push(url);
      }
    }
  }
}

// The tools that run shell commands. Both report output as `tool_response.stdout`; keep in step with the
// PostToolUse matcher in HookInstaller.ts.
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

function createdPrs(input: HookInput): string {
  return SHELL_TOOLS.has(input.tool_name ?? "") && /\bgh\s+pr\s+create\b/.test(String(input.tool_input?.command ?? "")) ? (input.tool_response?.stdout ?? "") : "";
}

// `gh pr create` whose output was cut (e.g. piped through `tail`): note its folder and branch, which the extension
// looks up with `gh pr list` and links like a sub-agent's PR.
function notePrBranch(input: HookInput): void {
  const command = String(input.tool_input?.command ?? "");
  const match = command.match(/\bgh\s+pr\s+create\b([^;&|]*)/);
  if (!SHELL_TOOLS.has(input.tool_name ?? "") || !match || createdPrs(input).match(PR_URL) || !fs.existsSync(path.join(DIR, `${input.session_id}.json`))) {
    return;
  }
  const { cwd, word } = shellContext(command, match.index ?? 0, input.cwd ?? process.cwd());
  let branch: string | undefined;
  let repo: string | undefined;
  const words = match[1].trim().split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const [flag, inline] = words[i].split(/=(.*)/);
    if (flag === "-H" || flag === "--head") {
      branch = word(inline ?? words[++i] ?? "").replace(/^[^:]*:/, "");
    } else if (flag === "-R" || flag === "--repo") {
      repo = word(inline ?? words[++i] ?? "");
    }
  }
  try {
    branch ||= execFileSync("git", ["-C", cwd, "branch", "--show-current"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return;
  }
  if (branch) {
    const line = JSON.stringify({ dir: cwd, branch, repo });
    fs.appendFileSync(path.join(DIR, `${input.session_id}.pr-branches`), `${line}\n`);
  }
}

function setState(record: SessionRecord, state: SessionState, now: number): void {
  if (record.state !== state) {
    record.stateSince = now;
  }
  record.state = state;
  if (state !== "idle" && state !== "ended") {
    record.interruptedAt = undefined;
  }
}

// Extracts every `[argus:<plugin>:<id>]` / legacy `[argus-card:<id>]` marker from a prompt, returning the
// markers stripped out and the links they carry.
function extractLinks(raw: string): { prompt: string; links: Record<string, string> } {
  const links: Record<string, string> = {};
  for (const match of raw.matchAll(MARKER_RE)) {
    links[match[1]] = match[2];
  }
  for (const match of raw.matchAll(LEGACY_CARD_MARKER)) {
    links.kanban = match[1];
  }
  const prompt = raw.replace(MARKER_RE, "").replace(LEGACY_CARD_MARKER, "").trim();
  return { prompt, links };
}

function apply(record: SessionRecord, input: HookInput, now: number): void {
  switch (input.hook_event_name) {
    case "SessionStart":
      if (input.source !== "compact" && (record.state === "working" || record.state === "permission" || record.state === "question")) {
        record.interruptedAt = Math.max(record.stateSince, record.lastPromptAt ?? 0);
      }
      setState(record, "idle", now);
      record.pending = undefined;
      // Background agents keep running through a compaction, but not across a restart or resume.
      if (input.source !== "compact") {
        record.subagents = undefined;
      }
      return;
    case "UserPromptSubmit": {
      const raw = stripIdeTags(input.prompt ?? "");
      const { prompt, links } = extractLinks(raw);
      if (Object.keys(links).length > 0) {
        record.links = { ...(record.links ?? {}), ...links };
      }
      if (prompt) {
        record.lastPrompt = clip(prompt, 200);
        record.title ??= clip(prompt, 120);
      }
      record.pending = undefined;
      record.lastMessageAt = now;
      record.lastPromptAt = now;
      setState(record, "working", now);
      return;
    }
    case "PreToolUse":
      if (input.tool_name === "AskUserQuestion") {
        record.pending = questionSummary(input.tool_input);
        setState(record, "question", now);
        return;
      }
      record.pending = undefined;
      record.lastTool = toolCall(input.tool_name ?? "tool", input.tool_input, input.cwd ?? record.cwd);
      // Noted here and not on PostToolUse, which Argus only hooks for Bash and PowerShell.
      if (PRODUCING_TOOLS.has(input.tool_name ?? "")) {
        record.producedAt = now;
      }
      setState(record, "working", now);
      return;
    case "PermissionRequest":
      // An Argus chat asks permission for the question tool too: that is still a question, not an approval.
      if (input.tool_name === "AskUserQuestion") {
        record.pending = questionSummary(input.tool_input);
        setState(record, "question", now);
        return;
      }
      record.pending = toolSummary(input.tool_name ?? "tool", input.tool_input);
      setState(record, "permission", now);
      return;
    case "Notification":
      if (input.notification_type === "permission_prompt" && record.state !== "permission" && record.state !== "question") {
        setState(record, "permission", now);
      }
      return;
    case "PostToolUse": {
      record.pending = undefined;
      setState(record, "working", now);
      const command = String(input.tool_input?.command ?? "");
      collectPrs(record, createdPrs(input));
      notePrBranch(input);
      if (createdPrs(input).match(PR_URL)) {
        record.producedAt = now;
      }
      linkWorktree(record, input.cwd);
      linkPendingWorktrees(record, now);
      const added = worktreeAddPath(command, input.cwd ?? record.cwd);
      if (added && !linkWorktree(record, added)) {
        record.pendingWorktrees = [...(record.pendingWorktrees ?? []).filter((item) => pathKey(item.path) !== pathKey(added)), { path: added, since: now }];
      }
      const stack = input.tool_name === "Bash" ? composeStack(command, input.cwd ?? record.cwd) : undefined;
      if (stack && !(record.composeStacks ?? []).some((known) => known.dir === stack.dir && known.project === stack.project)) {
        record.composeStacks = [...(record.composeStacks ?? []), stack];
      }
      return;
    }
    case "Stop":
      linkPendingWorktrees(record, now);
      record.pending = undefined;
      record.lastTool = undefined;
      if (input.last_assistant_message) {
        record.lastMessage = clip(input.last_assistant_message, 300);
      }
      record.lastMessageAt = now;
      if (!record.titleSource) {
        const title = chatTitle(input.transcript_path ?? record.transcriptPath);
        record.title = title ?? record.title;
        record.titled ||= title !== undefined;
      }
      setState(record, "done", now);
      return;
    case "SessionEnd":
      record.endReason = input.reason;
      record.subagents = undefined;
      // Keep "working" so the board can show a session closed mid-turn as interrupted, and "done" so an unread
      // reply still needs you after Argus stops a chat whose tab was closed.
      if (record.state !== "working" && record.state !== "done") {
        setState(record, "ended", now);
      }
      return;
    default:
      return;
  }
}

// A sub-agent running a tool means the permission prompt the main agent was blocked on (typically the Agent tool
// itself) has been answered. Nothing else reports that, so the card would sit in "needs you" while sub-agents work.
function clearPermissionFromSubAgent(input: HookInput): void {
  if (input.hook_event_name !== "PreToolUse" && input.hook_event_name !== "PostToolUse") {
    return;
  }
  const record = load(input.session_id);
  if (!record || record.state !== "permission") {
    return;
  }
  const now = Date.now();
  record.pending = undefined;
  setState(record, "working", now);
  record.updatedAt = now;
  save(record);
}

// Sub-agent and workflow agent hooks carry the parent's session_id. They append the PRs they open to a file the
// extension merges into the parent's PRs, as saving the record here could overwrite a parallel parent hook's save.
function linkSubAgentPrs(input: HookInput): void {
  const urls = createdPrs(input).match(PR_URL);
  if (urls && fs.existsSync(path.join(DIR, `${input.session_id}.json`))) {
    fs.appendFileSync(path.join(DIR, `${input.session_id}.prs`), urls.map((url) => `${url}\n`).join(""));
  }
  notePrBranch(input);
}

function trackSubAgent(input: HookInput): void {
  const record = load(input.session_id);
  if (!record || !input.agent_id) {
    return;
  }
  const subagents = { ...(record.subagents ?? {}) };
  if (input.hook_event_name === "SubagentStart") {
    subagents[input.agent_id] = input.agent_type || "agent";
  } else {
    delete subagents[input.agent_id];
  }
  record.subagents = Object.keys(subagents).length > 0 ? subagents : undefined;
  record.updatedAt = Date.now();
  save(record);
}

function hookMain(): void {
  const raw = readStdin();
  if (!raw.trim()) {
    return;
  }
  const input = JSON.parse(raw) as HookInput;
  if (!input.session_id) {
    return;
  }
  if (input.hook_event_name === "SubagentStart" || input.hook_event_name === "SubagentStop") {
    trackSubAgent(input);
    return;
  }
  if (input.agent_id) {
    clearPermissionFromSubAgent(input);
    linkSubAgentPrs(input);
    return;
  }

  const now = Date.now();
  const record: SessionRecord = load(input.session_id) ?? {
    sessionId: input.session_id,
    cwd: input.cwd ?? process.cwd(),
    startedAt: now,
    updatedAt: now,
    stateSince: now,
    state: "idle",
    prs: []
  };

  if (input.transcript_path) {
    record.transcriptPath = input.transcript_path;
  }
  // Compared with the session id: a claude started from the chat's shell inherits the variable.
  if (process.env.ARGUS_CHAT_SESSION === input.session_id) {
    record.chat = true;
  }

  apply(record, input, now);
  record.updatedAt = now;
  save(record);
}

// The session a `set` call without --session means: the only one in state "working", which the PreToolUse hook has
// just bumped because the agent is running this command.
function workingSessionId(): string | undefined {
  const working = fs
    .readdirSync(DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => load(file.slice(0, -5)))
    .filter((record): record is SessionRecord => record?.state === "working" && Date.now() - record.updatedAt < 120_000);
  if (working.length > 1) {
    throw new Error(`${working.length} sessions are working, pass --session: ${working.map((r) => `${r.sessionId} (${r.title ?? ""})`).join(", ")}`);
  }
  return working[0]?.sessionId;
}

const PR_ARG = /^https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/;

// `node session-tracker.ts set [--session <id>] --pr <url>...` links PRs the hooks missed (e.g. a script ran gh pr create).
function setPrs(args: string[]): void {
  let sessionId: string | undefined;
  const urls: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--session") {
      sessionId = args[++i];
    } else if (args[i] === "--pr" && PR_ARG.test(args[i + 1] ?? "")) {
      urls.push(args[++i]);
    } else {
      throw new Error(`bad argument: ${args[i]}. Usage: set [--session <id>] --pr <github pull request url>...`);
    }
  }
  sessionId ??= workingSessionId();
  const record = sessionId ? load(sessionId) : undefined;
  if (!record || urls.length === 0) {
    throw new Error("needs an existing session (--session <id>) and at least one --pr");
  }
  let linked = record.prs;
  try {
    linked = [...linked, ...fs.readFileSync(path.join(DIR, `${record.sessionId}.prs`), "utf8").split("\n")];
  } catch {
    // no sub-agent PRs
  }
  const added = urls.filter((url) => !linked.includes(url));
  record.prs.push(...added);
  record.updatedAt = Date.now();
  save(record);
  console.log(`Argus: linked ${added.length} PR(s), ${urls.length - added.length} already linked (session ${record.sessionId}).`);
}

function main(): void {
  if (process.argv[2] === "set") {
    try {
      setPrs(process.argv.slice(3));
    } catch (error) {
      process.stderr.write(`Argus: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    return;
  }
  // A Claude Code hook must never throw or print unexpected output, since stdout is shown to the agent as context
  // and a thrown error would break the event that invoked it.
  try {
    hookMain();
  } catch {
    // ignore
  }
}

main();
