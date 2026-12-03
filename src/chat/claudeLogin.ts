// What Claude Code's `claude_authenticate` control request returns: the claude.ai sign-in page twice over. The
// automatic one sends the browser back to Claude Code on localhost; the manual one ends on a page that shows a code
// to paste, for when localhost can't be reached (a remote window, say).
export interface ClaudeAuthenticateResponse {
  manualUrl?: string;
  automaticUrl?: string;
}

// The manual sign-in page shows `code#state`. Also takes the address of the page the browser ended on.
export function parseSignInCode(text: string): { code: string; state: string } | undefined {
  const trimmed = text.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      return code && state ? { code, state } : undefined;
    } catch {
      return undefined;
    }
  }
  const [code, state, ...rest] = trimmed.split("#");
  return code && state && rest.length === 0 && !/\s/.test(trimmed) ? { code, state } : undefined;
}

// No working Claude sign-in and no API key while using Anthropic's API: every message would fail. That covers an
// expired or revoked sign-in too: the CLI tries to refresh it as it starts and, when that's refused, clears it and
// reports tokenSource "none". Cloud providers, gateways and API keys sign in some other way, and a working
// subscription sign-in reports its account instead.
export function signedOut(account: { tokenSource?: string; apiKeySource?: string; apiProvider?: string } | undefined): boolean {
  return Boolean(account) && (account!.apiProvider ?? "firstParty") === "firstParty" && account!.tokenSource === "none" && (!account!.apiKeySource || account!.apiKeySource === "none");
}

// Claude Code's errors that only signing in again fixes, e.g. a control request after the refresh token was revoked:
// "OAuth refresh token is no longer valid; run /login to re-authenticate".
export function isSignInError(text: string): boolean {
  return /OAuth refresh token is no longer valid|OAuth session expired|run \/login\b|Not logged in/i.test(text);
}
