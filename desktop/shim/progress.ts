// withProgress: a notification with a progress bar (and Cancel when cancellable), or, for the Window, source
// control and view locations, a spinner in the status bar. The task's own promise decides when it ends.
import type { Runtime } from "./runtime.ts";
import { CancellationTokenSource } from "./types.ts";

interface ProgressOptions {
  location: number | { viewId: string };
  title?: string;
  cancellable?: boolean;
}

// vscode.ProgressLocation
const NOTIFICATION = 15;

export function createProgress(runtime: Runtime) {
  let counter = 0;
  return async function withProgress<T>(options: ProgressOptions, task: (progress: { report(value: { message?: string; increment?: number }): void }, token: CancellationTokenSource["token"]) => T | PromiseLike<T>): Promise<T> {
    const id = ++counter;
    const source = new CancellationTokenSource();
    const viewId = typeof options.location === "object" ? options.location.viewId : undefined;
    const kind = viewId ? "view" : options.location === NOTIFICATION ? "notification" : "window";
    runtime.notify("progress.start", { id, kind, viewId, title: options.title, cancellable: kind === "notification" && Boolean(options.cancellable) }, { ui: true });
    const subscription = runtime.on("progress.cancel", (params: { id: number }) => params.id === id && source.cancel());
    try {
      return await task(
        {
          report(value) {
            runtime.notify("progress.report", { id, message: value?.message, increment: value?.increment }, { ui: true });
          }
        },
        source.token
      );
    } finally {
      subscription.dispose();
      runtime.notify("progress.end", { id }, { ui: true });
      source.dispose();
    }
  };
}
