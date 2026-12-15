// Usage counts sent to PostHog. No vscode import, so the tests can load it.
// Only release builds carry a project key (the publish workflow adds it to package.json), so a build from source
// sends nothing.

export interface TelemetryConfig {
  key: string;
  host: string;
}

export type TelemetryProperties = Record<string, string | number | boolean>;

interface QueuedEvent {
  event: string;
  properties: TelemetryProperties;
  timestamp: string;
}

export type Send = (url: string, body: string) => Promise<void>;

// Events wait this long, or until this many are queued, so one request carries several.
const FLUSH_MS = 60_000;
const BATCH_SIZE = 20;
// While offline, keep at most this many and drop the oldest.
const MAX_QUEUED = 100;

/** The PostHog key and host from the packaged package.json's `argusTelemetry` field, or undefined when either is missing. */
export function telemetryConfig(packageJson: unknown): TelemetryConfig | undefined {
  const field = (packageJson as { argusTelemetry?: { posthogKey?: unknown; posthogHost?: unknown } } | undefined)?.argusTelemetry;
  const key = field?.posthogKey;
  const host = field?.posthogHost;
  if (typeof key !== "string" || !key.startsWith("phc_") || typeof host !== "string" || !host.startsWith("https://")) {
    return undefined;
  }
  let end = host.length;
  while (end > 0 && host[end - 1] === "/") {
    end--;
  }
  return { key, host: host.slice(0, end) };
}

/** Today's UTC date when no active event was sent today, else undefined. */
export function dailyActiveDue(lastSentDay: string | undefined, now: Date): string | undefined {
  const today = now.toISOString().slice(0, 10);
  return lastSentDay === today ? undefined : today;
}

/** The install or update event for a start of this version, given the version that last started on this machine. */
export function versionEvent(lastVersion: string | undefined, version: string): { event: string; properties: TelemetryProperties } | undefined {
  if (!lastVersion) {
    return { event: "extension_installed", properties: {} };
  }
  return lastVersion === version ? undefined : { event: "extension_updated", properties: { from_version: lastVersion } };
}

const post: Send = async (url, body) => {
  await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(10_000) });
};

export class PostHogClient {
  private queue: QueuedEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly config: TelemetryConfig;
  private readonly distinctId: string;
  private readonly common: TelemetryProperties;
  private readonly send: Send;

  constructor(config: TelemetryConfig, distinctId: string, common: TelemetryProperties, send: Send = post) {
    this.config = config;
    this.distinctId = distinctId;
    this.common = common;
    this.send = send;
  }

  capture(event: string, properties: TelemetryProperties = {}): void {
    this.queue.push({ event, properties: { ...this.common, ...properties }, timestamp: new Date().toISOString() });
    if (this.queue.length > MAX_QUEUED) {
      this.queue.splice(0, this.queue.length - MAX_QUEUED);
    }
    if (this.queue.length >= BATCH_SIZE) {
      void this.flush();
    } else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush(), FLUSH_MS);
      this.timer.unref?.();
    }
  }

  /** Drops queued events, e.g. when the user turns telemetry off. */
  clear(): void {
    this.queue = [];
    this.stopTimer();
  }

  /** Sends what is queued. Never throws: a failed request drops its events. */
  async flush(): Promise<void> {
    this.stopTimer();
    const batch = this.queue;
    this.queue = [];
    if (batch.length === 0) {
      return;
    }
    const body = JSON.stringify({
      api_key: this.config.key,
      batch: batch.map((item) => ({
        event: item.event,
        distinct_id: this.distinctId,
        timestamp: item.timestamp,
        // No person profile: PostHog still counts unique machines, but keeps no profile for each one.
        properties: { ...item.properties, $process_person_profile: false, $lib: "argus" }
      }))
    });
    try {
      await this.send(`${this.config.host}/batch/`, body);
    } catch {
      // Offline or blocked: usage counts aren't worth a retry or an error.
    }
  }

  private stopTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
