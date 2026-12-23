import { query, type Query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as os from "os";
import * as vscode from "vscode";
import { parseSignInCode, type ClaudeAuthenticateResponse } from "../../src/chat/claudeLogin";
import { QUERY_UNSUPPORTED } from "../../src/chat/daemonProtocol";

// The SDK methods behind the official extension's sign-in. They aren't in the SDK's published types, so a CLI or SDK
// without them falls back to `claude /login` in a terminal.
interface ClaudeAuthQuery {
  claudeAuthenticate?(loginWithClaudeAi: boolean): Promise<ClaudeAuthenticateResponse | undefined>;
  claudeOAuthCallback?(authorizationCode: string, state: string): Promise<unknown>;
  claudeOAuthWaitForCompletion?(): Promise<unknown>;
}

export interface SignInSource {
  // A chat's running Claude process. Signing in through it lets that chat carry on without a restart.
  query?: Query;
  cwd?: string;
  claudePath?: string;
}

type Outcome = { ok: true } | { ok: false; error: string };
type Choice = "again" | "code" | "cancel" | "done";

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

let running: Promise<boolean> | undefined;

// Signs Claude Code in with a Claude subscription (claude.ai), the same way /login does. Claude Code stores the new
// sign-in where every Claude process reads it. Resolves true once signed in, false when cancelled.
export function signInToClaude(source: SignInSource): Promise<boolean> {
  running ??= run(source).finally(() => (running = undefined));
  return running;
}

async function run(source: SignInSource): Promise<boolean> {
  const own = source.query ? undefined : shortLivedQuery(source);
  const q = (source.query ?? own!.query) as ClaudeAuthQuery;
  try {
    let reply: ClaudeAuthenticateResponse | undefined;
    try {
      reply = await q.claudeAuthenticate!(true);
    } catch (error) {
      if (message(error) === QUERY_UNSUPPORTED || typeof q.claudeAuthenticate !== "function") {
        return signInInTerminal(source);
      }
      throw error;
    }
    const page = reply?.automaticUrl ?? reply?.manualUrl;
    if (!page) {
      throw new Error("Claude Code didn't return a sign-in page.");
    }
    return await finish(q, page, reply?.manualUrl);
  } finally {
    own?.close();
  }
}

// Claude Code listens on localhost for the browser to come back from the sign-in page. While it waits, a picker
// offers to open the page again or to paste the code from the manual page instead.
async function finish(q: ClaudeAuthQuery, page: string, manualUrl: string | undefined): Promise<boolean> {
  let settled: Outcome | undefined;
  const outcome = Promise.resolve()
    .then(() => q.claudeOAuthWaitForCompletion!())
    .then(
      (): Outcome => (settled = { ok: true }),
      (error): Outcome => (settled = { ok: false, error: message(error) })
    );
  await open(page);
  for (;;) {
    const choice = settled ? "done" : await waitingPicker(outcome, Boolean(manualUrl));
    if (choice === "done") {
      const result = await outcome;
      if (!result.ok) {
        throw new Error(result.error);
      }
      return true;
    }
    if (choice === "cancel") {
      return false;
    }
    if (choice === "again") {
      await open(page);
      continue;
    }
    await open(manualUrl!);
    const text = await vscode.window.showInputBox({
      title: "Sign in to Claude",
      prompt: "Paste the code the sign-in page shows once you've signed in.",
      ignoreFocusOut: true,
      validateInput: (value) => (!value.trim() || parseSignInCode(value) ? undefined : "That isn't the code from the sign-in page: it looks like two parts joined by #.")
    });
    const parsed = text && !settled ? parseSignInCode(text) : undefined;
    if (!parsed) {
      continue;
    }
    try {
      await q.claudeOAuthCallback!(parsed.code, parsed.state);
      return true;
    } catch (error) {
      void vscode.window.showErrorMessage(`Argus: that code didn't sign you in: ${message(error)}`);
    }
  }
}

function waitingPicker(outcome: Promise<Outcome>, canPaste: boolean): Promise<Choice> {
  const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { choice: Choice }>();
  picker.title = "Sign in to Claude";
  picker.placeholder = "Finish signing in in your browser. This closes by itself once you're signed in.";
  picker.busy = true;
  picker.ignoreFocusOut = true;
  picker.items = [
    { label: "$(link-external) Open the sign-in page again", choice: "again" as const },
    ...(canPaste ? [{ label: "$(key) Paste a code instead", detail: "For when the browser can't get back to VS Code, e.g. in a remote window", choice: "code" as const }] : []),
    { label: "$(close) Cancel", choice: "cancel" as const }
  ];
  return new Promise((resolve) => {
    let done = false;
    const end = (choice: Choice) => {
      if (!done) {
        done = true;
        resolve(choice);
        picker.dispose();
      }
    };
    picker.onDidAccept(() => end(picker.selectedItems[0]?.choice ?? "cancel"));
    picker.onDidHide(() => end("cancel"));
    void outcome.then(() => end("done"));
    picker.show();
  });
}

async function open(url: string): Promise<void> {
  await vscode.env.openExternal(vscode.Uri.parse(url, true));
}

// For signing in with no chat running: a Claude process that only answers the sign-in requests. Hooks and MCP
// servers stay off, so the board never sees it and nothing else starts. Also used to read the model list.
export function shortLivedQuery(source: SignInSource): { query: Query; close(): void } {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    await held;
  }
  const q = query({
    prompt: prompt(),
    options: { cwd: source.cwd ?? os.homedir(), persistSession: false, settings: { disableAllHooks: true }, strictMcpConfig: true, mcpServers: {}, pathToClaudeCodeExecutable: source.claudePath }
  });
  void (async () => {
    try {
      for await (const _ of q) {
        // Nothing to show: only the control replies matter.
      }
    } catch {
      // Closing it ends the loop with an error.
    }
  })();
  return {
    query: q,
    close: () => {
      release();
      q.close();
    }
  };
}

function signInInTerminal(source: SignInSource): boolean {
  const shell = vscode.window.createTerminal({ name: "Claude /login", cwd: source.cwd, shellPath: source.claudePath ?? "claude", shellArgs: ["/login"] });
  shell.show();
  void vscode.window.showInformationMessage("Argus: this Claude Code can't sign in from Argus, so finish /login in the terminal.");
  return false;
}
