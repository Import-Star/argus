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
