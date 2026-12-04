// The window page's line to the main process (and through it to the extension host).
interface ShellBridge {
  send(message: unknown): void;
  onMessage(listener: (message: any) => void): void;
}

export const bridge = (window as unknown as { argusShell: ShellBridge }).argusShell;

export const sendEvent = (name: string, params?: unknown) => bridge.send({ kind: "event", name, params });
