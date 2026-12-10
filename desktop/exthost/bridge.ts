// Request/response and events between an extension host and the rest of the app (the main process and the
// window page), over any transport that can post a message and receive one: Electron's parentPort in the real
// app, a pair of plain objects in tests.
import type { CallOptions, Runtime } from "../shim/runtime.ts";
import type { IDisposable } from "../shim/types.ts";

export interface Transport {
  post(message: unknown): void;
  // Listener for messages from the other side. Returns a function that stops listening.
  listen(listener: (message: unknown) => void): () => void;
}

type Wire =
  | { kind: "request"; id: number; method: string; params: unknown }
  | { kind: "response"; id: number; result?: unknown; error?: string }
  | { kind: "event"; name: string; params: unknown };

export class Bridge implements Runtime {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  private readonly handlers = new Map<string, Set<(params: any) => void>>();
  private readonly requestHandlers = new Map<string, (params: any) => unknown>();
  private readonly stop: () => void;
  // Calls for the window page wait here until it says it is ready.
  private shellReady = false;
  private waiting: Array<() => void> = [];
  private closed = false;
  private readonly transport: Transport;
  private readonly logLine: (message: string) => void;

  constructor(transport: Transport, logLine: (message: string) => void = () => {}) {
    this.transport = transport;
    this.logLine = logLine;
    this.stop = transport.listen((message) => this.receive(message as Wire));
  }

  call<T = unknown>(method: string, params?: unknown, options?: CallOptions): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const send = () => {
        // After close the call never settles, as in VS Code when its extension host stops. Rejecting would turn
        // every un-awaited UI call in the core (void window.showInformationMessage(...)) into an unhandled rejection.
        if (this.closed) {
          return;
        }
        const id = this.nextId++;
        this.pending.set(id, { resolve, reject });
        this.transport.post({ kind: "request", id, method, params } satisfies Wire);
      };
      this.deliver(send, options);
    });
  }

  notify(method: string, params?: unknown, options?: CallOptions): void {
    this.deliver(() => {
      if (!this.closed) {
        this.transport.post({ kind: "event", name: method, params } satisfies Wire);
      }
    }, options);
  }

  on(name: string, handler: (params: any) => void): IDisposable {
    const set = this.handlers.get(name) ?? new Set();
    set.add(handler);
    this.handlers.set(name, set);
    return { dispose: () => void set.delete(handler) };
  }

  // The other side may ask us things too.
  handle(method: string, handler: (params: any) => unknown): void {
    this.requestHandlers.set(method, handler);
  }

  log(message: string): void {
    this.logLine(message);
  }

  // The window page is ready: send what was held back, in order.
  setShellReady(): void {
    this.shellReady = true;
    const waiting = this.waiting;
    this.waiting = [];
    for (const send of waiting) {
      send();
    }
  }

  get isShellReady(): boolean {
    return this.shellReady;
  }

  close(): void {
    this.closed = true;
    this.stop();
    // Calls still waiting for an answer are dropped without settling (see call()).
    this.pending.clear();
    this.waiting = [];
  }

  private deliver(send: () => void, options?: CallOptions): void {
    if (options?.ui && !this.shellReady) {
      this.waiting.push(send);
    } else {
      send();
    }
  }

  private receive(message: Wire): void {
    if (!message || typeof message !== "object") {
      return;
    }
    if (message.kind === "response") {
      const entry = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (entry) {
        message.error === undefined ? entry.resolve(message.result) : entry.reject(new Error(message.error));
      }
    } else if (message.kind === "event") {
      for (const handler of [...(this.handlers.get(message.name) ?? [])]) {
        try {
          handler(message.params);
        } catch (error) {
          this.logLine(`handler for ${message.name} threw: ${error instanceof Error ? error.stack : String(error)}`);
        }
      }
    } else if (message.kind === "request") {
      const handler = this.requestHandlers.get(message.method);
      Promise.resolve()
        .then(() => {
          if (!handler) {
            throw new Error(`no handler for ${message.method}`);
          }
          return handler(message.params);
        })
        .then(
          (result) => this.transport.post({ kind: "response", id: message.id, result } satisfies Wire),
          (error) => this.transport.post({ kind: "response", id: message.id, error: error instanceof Error ? error.message : String(error) } satisfies Wire)
        );
    }
  }
}

// Two transports wired to each other, for tests.
export function transportPair(): [Transport, Transport] {
  const make = () => ({ listeners: new Set<(message: unknown) => void>() });
  const a = make();
  const b = make();
  const deliver = (target: ReturnType<typeof make>, message: unknown) => {
    // Structured clone, like a real message port, and asynchronous.
    const copy = structuredClone(message);
    queueMicrotask(() => target.listeners.forEach((listener) => listener(copy)));
  };
  const transport = (self: ReturnType<typeof make>, other: ReturnType<typeof make>): Transport => ({
    post: (message) => deliver(other, message),
    listen(listener) {
      self.listeners.add(listener);
      return () => void self.listeners.delete(listener);
    }
  });
  return [transport(a, b), transport(b, a)];
}
