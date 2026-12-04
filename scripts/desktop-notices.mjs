// Writes out/desktop/THIRD_PARTY_NOTICES.txt: the licence of every third-party package that ends up in Argus Desktop.
// Which packages: the node_modules paths in the source maps of out/** (the bundles esbuild made, so exactly what was
// bundled), plus what has no source map or is not bundled (the minified Mermaid bundle and its dependencies, node-pty,
// the codicons font, Electron itself). Run after `npm run compile` (desktop:dist does).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const modules = path.join(root, "node_modules");

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "snapshots") yield* walk(full);
    } else if (entry.name.endsWith(".map")) {
      yield full;
    }
  }
}

// "../../node_modules/@scope/pkg/dist/x.js" -> "@scope/pkg" (the innermost node_modules, for nested copies).
function packageOf(source) {
  const parts = source.replaceAll("\\", "/").split("/");
  const at = parts.lastIndexOf("node_modules");
  if (at < 0) return undefined;
  const first = parts[at + 1];
  return first?.startsWith("@") ? `${first}/${parts[at + 2]}` : first;
}

const names = new Set();
for (const file of walk(path.join(root, "out"))) {
  try {
    for (const source of JSON.parse(readFileSync(file, "utf8")).sources ?? []) {
      const name = packageOf(source);
      if (name) names.add(name);
    }
  } catch {
    // a map that does not parse has no sources worth listing
  }
}

const readPackage = (name) => {
  try {
    return JSON.parse(readFileSync(path.join(modules, name, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
};

// Mermaid is bundled without a source map: take it and everything it depends on.
const closure = (start) => {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    const pkg = readPackage(name);
    if (!pkg) return;
    seen.add(name);
    Object.keys(pkg.dependencies ?? {}).forEach(visit);
  };
  visit(start);
  return seen;
};
for (const name of closure("mermaid")) names.add(name);
for (const name of ["@lydell/node-pty", `@lydell/node-pty-${process.platform}-${process.arch}`, "@vscode/codicons", "@xterm/xterm", "electron"]) {
  if (readPackage(name)) names.add(name);
}

const licenceFile = (dir) => {
  const found = readdirSync(dir).find((file) => /^(licen[sc]e|copying|unlicense)(\.|$)/i.test(file));
  return found ? readFileSync(path.join(dir, found), "utf8").trim() : undefined;
};
const licenceName = (pkg) => (typeof pkg.license === "string" ? pkg.license : pkg.license?.type ?? (pkg.licenses ?? []).map((entry) => entry.type).join(" OR ")) || "UNKNOWN";

const lines = [
  "THIRD-PARTY NOTICES",
  "",
  "Argus Desktop is MIT licensed (see LICENSE). It includes the following third-party software, each under its own licence.",
  "Electron also ships its own LICENSE and LICENSES.chromium.html next to the executable.",
  ""
];
const entries = [...names].sort((a, b) => a.localeCompare(b)).flatMap((name) => {
  const pkg = readPackage(name);
  return pkg ? [{ name, pkg }] : [];
});
const unknown = [];
for (const { name, pkg } of entries) {
  const licence = licenceName(pkg);
  if (licence === "UNKNOWN" && !licenceFile(path.join(modules, name))) unknown.push(name);
  const repo = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url ?? pkg.homepage ?? "";
  lines.push("=".repeat(78), `${name} ${pkg.version ?? ""}`.trim(), `Licence: ${licence}`);
  if (repo) lines.push(`Source: ${repo.replace(/^git\+/, "")}`);
  lines.push("", licenceFile(path.join(modules, name)) ?? `(${name} ships no licence file; its package.json declares ${licence}.)`, "");
}
if (names.has("@vscode/codicons")) {
  lines.push("=".repeat(78), "The icon font in this app is @vscode/codicons, (c) Microsoft Corporation, licensed CC-BY-4.0: https://creativecommons.org/licenses/by/4.0/", "");
}

mkdirSync(path.join(root, "out", "desktop"), { recursive: true });
const target = path.join(root, "out", "desktop", "THIRD_PARTY_NOTICES.txt");
writeFileSync(target, lines.join("\n"));
console.log(`wrote ${path.relative(root, target)}: ${entries.length} packages`);
if (unknown.length) console.warn(`no licence field: ${unknown.join(", ")}`);
