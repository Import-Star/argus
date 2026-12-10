// Native OS notifications for messages the extension shows while the window is not in front.
export interface MessageParams {
  severity: "info" | "warning" | "error";
  message: string;
  detail?: string;
}

const MAX_BODY = 240;

export function notificationFor(params: MessageParams): { title: string; body: string } {
  const title = params.severity === "error" ? "Argus: error" : params.severity === "warning" ? "Argus: warning" : "Argus";
  // The extension prefixes its own messages with "Argus: "; the title already says it.
  const text = params.message.replace(/^Argus:\s*/, "");
  const body = (params.detail ? `${text}\n${params.detail}` : text).trim();
  return { title, body: body.length > MAX_BODY ? `${body.slice(0, MAX_BODY - 1)}…` : body };
}

export interface NotifyContext {
  windowFocused: boolean;
  supported: boolean;
  // ARGUS_DESKTOP_NO_NOTIFICATIONS: tests and unattended runs never pop real notifications.
  disabled: boolean;
}

export function shouldNotify(context: NotifyContext): boolean {
  return !context.windowFocused && context.supported && !context.disabled;
}
