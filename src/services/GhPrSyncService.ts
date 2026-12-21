import { execFile } from "child_process";
import { promisify } from "util";
import * as fs from "fs";
import * as vscode from "vscode";
import { parsePullRequestLinks, PullRequestRef } from "./PrLinkParser";
import { isBot, PrActivity, PrComment } from "./prActivity";
import { PrCheck, PrSummary } from "../types";
import { output } from "./log";

const execFileAsync = promisify(execFile);

interface PrCacheItem {
  expiresAt: number;
  data: PrSummary;
}

interface GhReview {
  state?: string;
  author?: { login?: string };
}

interface GhStatusCheck {
  context?: string;
  name?: string;
  status?: string;
  conclusion?: string;
}

interface GhPrNode {
  title?: string;
  url?: string;
  state?: string;
  isDraft?: boolean;
  closedAt?: string | null;
  updatedAt?: string;
  mergeable?: string;
  reviewDecision?: string;
  reviews?: { nodes?: GhReview[] };
  reviewThreads?: { nodes?: Array<{ isResolved?: boolean }> };
  commits?: { nodes?: Array<{ commit?: { statusCheckRollup?: { contexts?: { nodes?: GhStatusCheck[] } } | null } }> };
}

interface GhBatchResponse {
  data?: Record<string, { pullRequest?: GhPrNode | null } | null>;
  errors?: Array<{ path?: string[]; message?: string }>;
}

const BATCH_SIZE = 50;
const PR_FIELDS = `title url state isDraft closedAt updatedAt mergeable reviewDecision
  reviews(last: 100) { nodes { state author { login } } }
  reviewThreads(first: 100) { nodes { isResolved } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    ... on CheckRun { name status conclusion }
    ... on StatusContext { context }
  } } } } } }`;

interface GhComment {
  id?: string;
  author?: { login?: string; __typename?: string } | null;
  body?: string;
  url?: string;
  path?: string;
}

interface GhActivityNode {
  title?: string;
  mergeable?: string;
  comments?: { nodes?: GhComment[] };
  reviews?: { nodes?: GhComment[] };
  reviewThreads?: { nodes?: Array<{ comments?: { nodes?: GhComment[] } }> };
}

interface GhActivityResponse {
  data?: { viewer?: { login?: string } } & Record<string, unknown>;
}

const COMMENT_FIELDS = "id author { login __typename } body url";
const ACTIVITY_FIELDS = `title mergeable
  comments(last: 50) { nodes { ${COMMENT_FIELDS} } }
  reviews(last: 50) { nodes { ${COMMENT_FIELDS} } }
  reviewThreads(last: 50) { nodes { comments(last: 20) { nodes { ${COMMENT_FIELDS} path } } } }`;

function activityComments(node: GhActivityNode): PrComment[] {
  const map = (kind: PrComment["kind"]) => (c: GhComment): PrComment[] =>
    c.id ? [{ id: c.id, author: c.author?.login ?? "ghost", bot: isBot(c.author?.login ?? "", c.author?.__typename), kind, body: c.body ?? "", url: c.url ?? "", path: c.path }] : [];
  return [
    ...(node.comments?.nodes ?? []).flatMap(map("comment")),
    ...(node.reviews?.nodes ?? []).flatMap(map("review")),
    ...(node.reviewThreads?.nodes ?? []).flatMap((thread) => (thread.comments?.nodes ?? []).flatMap(map("inline")))
  ];
}

export class GhPrSyncService {
  private readonly cache = new Map<string, PrCacheItem>();
  private ghPath: string | null | undefined;
  private batchSize = BATCH_SIZE;

  // Canonical PR URL -> summary. Used both for session cards and for ArgusApi.prs.get.
  public async summarize(urls: string[], skipCache = false): Promise<Map<string, PrSummary>> {
    const result = new Map<string, PrSummary>();
    const availability = await this.checkGhAvailable();
    if (!availability.ok) {
      return result;
    }
    const now = Date.now();
    const stale: PullRequestRef[] = [];
    for (const ref of urls.flatMap((url) => parsePullRequestLinks(url))) {
      const cached = this.cache.get(ref.key);
      // A merged PR can't change, so it is never looked up again, even with skipCache. A closed one can be reopened.
      if (cached && (cached.data.state === "MERGED" || (!skipCache && cached.expiresAt > now))) {
        result.set(ref.url, cached.data);
      } else {
        stale.push(ref);
      }
    }
    let size = this.batchSize;
    for (let i = 0; i < stale.length; ) {
      const batch = stale.slice(i, i + size);
      const summaries = await this.fetchBatch(batch);
      if (typeof summaries === "string") {
        // GitHub times out (HTTP 504) on queries that take over 10s, so retry in smaller batches.
        if (size > 1) {
          size = Math.ceil(size / 2);
          output.appendLine(`${new Date().toISOString()} PR lookup of ${batch.length} PRs failed (${summaries}), retrying ${size} at a time`);
          continue;
        }
        for (const ref of stale.slice(i)) {
          result.set(ref.url, this.failed(ref, summaries));
        }
        break;
      }
      this.batchSize = size;
      for (const summary of summaries) {
        result.set(summary.url, summary);
      }
      i += batch.length;
    }
    return result;
  }

  // Recent comments and merge state, by canonical PR URL. PRs that fail are left out.
  public async fetchActivity(urls: string[]): Promise<Map<string, PrActivity>> {
    const result = new Map<string, PrActivity>();
    const refs = urls.flatMap((url) => parsePullRequestLinks(url));
    for (let i = 0; i < refs.length; i += 10) {
      const batch = refs.slice(i, i + 10);
      const query = `query { viewer { login } ${batch
        .map((ref, n) => `pr${n}: repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { pullRequest(number: ${ref.number}) { ${ACTIVITY_FIELDS} } }`)
        .join("\n")}}`;
      let response: GhActivityResponse;
      try {
        const ghPath = await this.findGhPath();
        const { stdout } = await execFileAsync(ghPath, ["api", "graphql", "-f", `query=${query}`], { timeout: 30000, maxBuffer: 20 * 1024 * 1024 });
        response = JSON.parse(stdout) as GhActivityResponse;
      } catch (error) {
        try {
          response = JSON.parse((error as { stdout?: string }).stdout ?? "") as GhActivityResponse;
        } catch {
          output.appendLine(`${new Date().toISOString()} PR activity lookup failed: ${this.errorMessage(error)}`);
          continue;
        }
      }
      const viewer = response.data?.viewer?.login;
      batch.forEach((ref, n) => {
        const node = (response.data?.[`pr${n}`] as { pullRequest?: GhActivityNode | null } | undefined)?.pullRequest;
        if (node) {
          result.set(ref.url, { key: ref.key, url: ref.url, title: node.title, mergeable: node.mergeable, viewer, comments: activityComments(node) });
        }
      });
    }
    return result;
  }

  // The URL of the PR whose head is `branch`, in the repo checked out at `dir` unless `repo` names another.
  public async prForBranch(dir: string, branch: string, repo?: string): Promise<string | undefined> {
    try {
      const ghPath = await this.findGhPath();
      const args = ["pr", "list", "--head", branch, "--state", "all", "--limit", "1", "--json", "url", "--jq", ".[0].url", ...(repo ? ["--repo", repo] : [])];
      const { stdout } = await execFileAsync(ghPath, args, { cwd: dir, timeout: 30000 });
      return stdout.trim() || undefined;
    } catch (error) {
      output.appendLine(`${new Date().toISOString()} PR lookup for branch ${branch} in ${dir} failed: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  private async findGhPath(): Promise<string> {
    // Return cached path if we've already searched
    if (this.ghPath !== undefined) {
      if (this.ghPath === null) {
        throw new Error("GitHub CLI (gh) not found. Install from https://cli.github.com");
      }
      return this.ghPath;
    }

    // Common paths to search on macOS, Linux, and Windows
    const candidates = [
      "gh", // Try PATH first
      "/usr/local/bin/gh", // Homebrew on Intel macOS
      "/opt/homebrew/bin/gh", // Homebrew on Apple Silicon
      "/usr/bin/gh", // System
      "C:\\Program Files\\GitHub CLI\\gh.exe", // Windows
      "C:\\Program Files (x86)\\GitHub CLI\\gh.exe" // Windows 32-bit
    ];

    for (const candidate of candidates) {
      try {
        // Try to stat the file (works for absolute paths)
        if (candidate.includes("/") || candidate.includes("\\")) {
          if (fs.existsSync(candidate)) {
            this.ghPath = candidate;
            return candidate;
          }
        } else {
          // For PATH entries, try to execute --version
          try {
            await execFileAsync(candidate, ["--version"], { timeout: 3000 });
            this.ghPath = candidate;
            return candidate;
          } catch {
            // Not in PATH, continue searching
          }
        }
      } catch {
        // Continue to next candidate
      }
    }

    // Mark as not found and throw
    this.ghPath = null;
    throw new Error("GitHub CLI (gh) not found. Install from https://cli.github.com");
  }

  public async checkGhAvailable(): Promise<{ ok: boolean; message?: string }> {
    try {
      const ghPath = await this.findGhPath();
      await execFileAsync(ghPath, ["--version"], { timeout: 7000 });
      return { ok: true };
    } catch (error) {
      return { ok: false, message: this.errorMessage(error, "GitHub CLI (gh) not found. Install from https://cli.github.com") };
    }
  }

  private ttlMs(): number {
    const configured = vscode.workspace.getConfiguration("argus.prs").get<number>("cacheSeconds", 300);
    return Math.max(30, configured) * 1000;
  }

  // Returns the error message when the whole call fails.
  private async fetchBatch(refs: PullRequestRef[]): Promise<PrSummary[] | string> {
    const query = `query {${refs
      .map((ref, i) => `pr${i}: repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { pullRequest(number: ${ref.number}) { ${PR_FIELDS} } }`)
      .join("\n")}}`;

    let response: GhBatchResponse = {};
    try {
      const ghPath = await this.findGhPath();
      const { stdout } = await execFileAsync(ghPath, ["api", "graphql", "-f", `query=${query}`], { timeout: 30000, maxBuffer: 20 * 1024 * 1024 });
      response = JSON.parse(stdout) as GhBatchResponse;
    } catch (error) {
      // gh exits non-zero when any one PR fails, but still prints the rest of the batch.
      const stdout = (error as { stdout?: string }).stdout;
      try {
        response = JSON.parse(stdout ?? "") as GhBatchResponse;
      } catch {
        return (error as { stderr?: string }).stderr?.trim() || this.errorMessage(error, "Failed to sync PR. Ensure gh is installed and run `gh auth login`.");
      }
    }

    // A query that runs too long can come back with PRs left out and no error for them.
    const missing = refs.filter((_, i) => !response.data?.[`pr${i}`]?.pullRequest && !response.errors?.some((e) => e.path?.[0] === `pr${i}`));
    if (missing.length > 0) {
      return `GitHub returned no data for ${missing.length} of ${refs.length} PRs`;
    }

    const now = Date.now();
    return refs.map((ref, i) => {
      const node = response.data?.[`pr${i}`]?.pullRequest;
      if (!node) {
        return this.failed(ref, response.errors?.find((e) => e.path?.[0] === `pr${i}`)?.message ?? "PR not found.");
      }
      const data: PrSummary = {
        key: ref.key,
        title: node.title,
        url: ref.url,
        state: node.state ?? "unknown",
        isDraft: Boolean(node.isDraft),
        closedAt: node.closedAt ?? undefined,
        updatedAt: node.updatedAt,
        mergeable: node.mergeable,
        reviewDecision: node.reviewDecision ?? undefined,
        reviewers: this.dedupeReviewers(node.reviews?.nodes),
        unresolvedThreads: node.reviewThreads?.nodes?.filter((thread) => !thread.isResolved).length ?? 0,
        checks: this.mapChecks(node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes),
        syncedAt: new Date().toISOString()
      };
      this.cache.set(ref.key, { data, expiresAt: now + this.ttlMs() });
      return data;
    });
  }

  private failed(ref: PullRequestRef, error: string): PrSummary {
    const data: PrSummary = { key: ref.key, url: ref.url, state: "unknown", isDraft: false, reviewers: [], checks: [], syncedAt: new Date().toISOString(), error };
    this.cache.set(ref.key, { data, expiresAt: Date.now() + 15000 });
    return data;
  }

  private mapChecks(value: GhStatusCheck[] | undefined): PrCheck[] {
    if (!Array.isArray(value)) {
      return [];
    }

    return value.map((check) => ({
      name: check.context ?? check.name ?? "check",
      status: check.status ?? "UNKNOWN",
      conclusion: check.conclusion
    }));
  }

  private dedupeReviewers(reviews: GhReview[] | undefined): Array<{ login: string; state: string }> {
    if (!Array.isArray(reviews)) {
      return [];
    }

    const stateRank: Record<string, number> = {
      CHANGES_REQUESTED: 4,
      APPROVED: 3,
      COMMENTED: 2,
      DISMISSED: 1,
      PENDING: 0
    };

    const byLogin = new Map<string, { login: string; state: string }>();

    for (const review of reviews) {
      const login = review.author?.login?.trim();
      if (!login) {
        continue;
      }

      const nextState = (review.state ?? "COMMENTED").toUpperCase();
      const existing = byLogin.get(login);
      if (!existing) {
        byLogin.set(login, { login, state: nextState });
        continue;
      }

      const existingRank = stateRank[existing.state] ?? -1;
      const nextRank = stateRank[nextState] ?? -1;
      if (nextRank >= existingRank) {
        byLogin.set(login, { login, state: nextState });
      }
    }

    return [...byLogin.values()].sort((a, b) => a.login.localeCompare(b.login));
  }

  private errorMessage(error: unknown, fallback = "Unexpected error."): string {
    if (error instanceof Error) {
      return error.message;
    }

    return fallback;
  }
}
