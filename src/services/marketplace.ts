import { execFile } from "child_process";
import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);
export const MARKER = ".argus-marketplace.json";
const ID = /^[a-z0-9][a-z0-9-]*$/;

export interface MarketplaceEntry {
  id: string;
  name: string;
  description: string;
  version: string;
  url: string;
  sha256: string;
  homepage?: string;
}

export function parseMarketplace(raw: unknown): MarketplaceEntry[] {
  const plugins = (raw as { plugins?: unknown })?.plugins;
  if (!Array.isArray(plugins)) {
    throw new Error('the marketplace file has no "plugins" list.');
  }
  return plugins.filter(
    (entry): entry is MarketplaceEntry =>
      typeof entry?.id === "string" &&
      ID.test(entry.id) &&
      typeof entry.name === "string" &&
      typeof entry.version === "string" &&
      typeof entry.url === "string" &&
      entry.url.startsWith("https://") &&
      typeof entry.sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(entry.sha256)
  ).map((entry) => ({ ...entry, description: typeof entry.description === "string" ? entry.description : "" }));
}

export async function fetchMarketplace(url: string): Promise<MarketplaceEntry[]> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`${url} returned HTTP ${response.status}.`);
  }
  return parseMarketplace(await response.json());
}

// Positive when a is newer. Compares the numeric x.y.z parts only.
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) => version.split(/[.+-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  const [left, right] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    if ((left[i] ?? 0) !== (right[i] ?? 0)) {
      return (left[i] ?? 0) - (right[i] ?? 0);
    }
  }
  return 0;
}

// Only folders the marketplace put there are updated or removed, never a plugin someone cloned or symlinked in.
export function isManaged(folder: string): boolean {
  return !fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink() && fs.existsSync(path.join(folder, MARKER));
}

// Downloads the plugin's archive, checks it against the sha256 in the marketplace file, unpacks it next to the
// plugins and only then swaps it in, so a failed install leaves the old version in place. Returns the folder.
export async function installPlugin(entry: MarketplaceEntry, pluginsDir: string): Promise<string> {
  const target = path.join(pluginsDir, entry.id);
  if (fs.existsSync(target) && !isManaged(target)) {
    throw new Error(`${target} wasn't installed from the marketplace. Remove it first to install this one.`);
  }
  const response = await fetch(entry.url);
  if (!response.ok) {
    throw new Error(`${entry.url} returned HTTP ${response.status}.`);
  }
  const archive = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(archive).digest("hex");
  if (sha256 !== entry.sha256) {
    throw new Error(`the download's sha256 is ${sha256}, but the marketplace lists ${entry.sha256}.`);
  }

  const staging = await fs.promises.mkdtemp(path.join(pluginsDir, ".install-"));
  try {
    await fs.promises.writeFile(path.join(staging, "plugin.tar.gz"), archive);
    await fs.promises.mkdir(path.join(staging, "plugin"));
    // Relative paths: GNU tar (e.g. Git Bash on Windows) reads "C:\..." as a remote host.
    await execFileAsync("tar", ["-xzf", "plugin.tar.gz", "-C", "plugin"], { cwd: staging });
    const unpacked = path.join(staging, "plugin");
    const manifest = JSON.parse(await fs.promises.readFile(path.join(unpacked, "argus-plugin.json"), "utf8")) as { id?: unknown };
    if (manifest.id !== entry.id) {
      throw new Error(`the archive holds plugin "${String(manifest.id)}", not "${entry.id}".`);
    }
    await fs.promises.writeFile(path.join(unpacked, MARKER), JSON.stringify({ url: entry.url, sha256 }, null, 2));
    await fs.promises.rm(target, { recursive: true, force: true });
    await fs.promises.rename(unpacked, target);
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true });
  }
  return target;
}

export async function uninstallPlugin(folder: string): Promise<void> {
  if (!isManaged(folder)) {
    throw new Error(`${folder} wasn't installed from the marketplace, so Argus won't delete it.`);
  }
  await fs.promises.rm(folder, { recursive: true, force: true });
}
