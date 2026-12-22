// Merges the per-architecture electron-updater manifests of one release into one file.
// Usage: node scripts/merge-update-manifests.mjs <out.yml> <in1.yml> <in2.yml> ...
//
// electron-builder writes latest-mac.yml once per macOS build, and the x64 and arm64 builds run on different runners,
// so each manifest lists only its own files. The release has one latest-mac.yml, and electron-updater picks the
// right file from its `files:` list by the arch in the file name, so the lists are joined.
import { readFileSync, writeFileSync } from "node:fs";

// latest*.yml is simple, machine-written YAML: scalar keys at the top, then `files:` as a list of `- url:` blocks.
export function parseManifest(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => line === "files:");
  if (start < 0) {
    throw new Error("no files: list in the manifest");
  }
  let end = start + 1;
  while (end < lines.length && (lines[end].startsWith(" ") || lines[end].startsWith("-"))) {
    end++;
  }
  const entries = [];
  for (const line of lines.slice(start + 1, end)) {
    if (/^\s*- url:/.test(line)) {
      entries.push([line]);
    } else if (entries.length > 0) {
      entries[entries.length - 1].push(line);
    }
  }
  const version = /^version:\s*(.+?)\s*$/m.exec(text)?.[1];
  return { version, head: lines.slice(0, start), entries, tail: lines.slice(end) };
}

export function mergeManifests(texts) {
  if (texts.length === 0) {
    throw new Error("no manifests to merge");
  }
  const parsed = texts.map(parseManifest);
  const seen = new Set();
  const entries = [];
  for (const manifest of parsed) {
    if (manifest.version !== parsed[0].version) {
      throw new Error(`manifests are for different versions: ${parsed[0].version} and ${manifest.version}`);
    }
    for (const entry of manifest.entries) {
      const url = /url:\s*(.+?)\s*$/.exec(entry[0])?.[1] ?? entry[0];
      if (!seen.has(url)) {
        seen.add(url);
        entries.push(entry);
      }
    }
  }
  // The top-level path/sha512 (the first manifest's) are kept as they are: the updater reads the `files:` list.
  return [...parsed[0].head, "files:", ...entries.flat(), ...parsed[0].tail].join("\n");
}

if (import.meta.main) {
  const [out, ...inputs] = process.argv.slice(2);
  if (!out || inputs.length === 0) {
    console.error("Usage: node scripts/merge-update-manifests.mjs <out.yml> <in.yml>...");
    process.exit(2);
  }
  writeFileSync(out, mergeManifests(inputs.map((file) => readFileSync(file, "utf8"))));
  console.log(`Wrote ${out} from ${inputs.length} manifest(s).`);
}
