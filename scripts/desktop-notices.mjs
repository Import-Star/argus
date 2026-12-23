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

// "../../node_modules/@scope/pkg/dist/x.js" -> "@scope/pkg"; a nested copy keeps its path ("electron-updater/node_modules/semver"),
// so it is read from where it is installed. "webpack://vscode-uri/src/uri.ts" (a package that ships a webpack bundle with its
// own source map) -> "vscode-uri"; "webpack://vscode-uri/node_modules/path-browserify/x.js" -> "path-browserify" (innermost).
function packageOf(source) {
  const parts = source.replaceAll("\\", "/").split("/");
  const first = parts.indexOf("node_modules");
  const last = parts.lastIndexOf("node_modules");
  if (first < 0) {
    const m = /^webpack:\/\/(@[^/]+\/[^/]+|[^/.][^/]*)\/(?!webpack\/)/.exec(source);
    return m && !m[1].startsWith("_N_E") ? { name: m[1], dir: m[1] } : undefined;
  }
  const take = (at) => (parts[at + 1]?.startsWith("@") ? [parts[at + 1], parts[at + 2]] : [parts[at + 1]]);
  const name = take(last).join("/");
  if (!name || name.includes("undefined")) return undefined;
  // Nested under another installed package only when the outer one is a real path (not a webpack:// bundle name).
  const dir = source.startsWith("webpack://") || first === last ? name : [...take(first), "node_modules", name].join("/");
  return { name, dir };
}

const headerOf = (text) =>
  text
    .split(/\r?\n/)
    .slice(0, 40)
    .filter((line) => /^\s*(\/\/|\*|\/\*)/.test(line))
    .map((line) => line.replace(/^\s*(\/\/|\/?\*+\/?)\s?/, ""))
    .join("\n")
    .trim();

const names = new Map(); // install dir under node_modules -> display name
const embedded = new Map(); // bundled but not installed: name -> licence header found in the source map
for (const file of walk(path.join(root, "out"))) {
  try {
    const map = JSON.parse(readFileSync(file, "utf8"));
    (map.sources ?? []).forEach((source, i) => {
      const found = packageOf(source);
      if (!found) return;
      names.set(found.dir, found.name);
      const text = map.sourcesContent?.[i];
      if (typeof text === "string" && /Permission is hereby granted|Licensed under|SPDX-License-Identifier/i.test(text.slice(0, 4000)) && !embedded.has(found.dir)) {
        embedded.set(found.dir, headerOf(text));
      }
    });
  } catch {
    // a map that does not parse has no sources worth listing
  }
}

const readPackage = (name) => {
  try {
    return JSON.parse(readFileSync(path.join(modules, ...name.split("/"), "package.json"), "utf8"));
  } catch {
    return undefined;
  }
};

// Mermaid is bundled without a source map: take it and everything it depends on, resolved the way Node (and so esbuild)
// does: a copy nested under the requiring package wins over the top-level one. Keyed by install dir, like packageOf.
const parentOf = (dir) => {
  const at = dir.lastIndexOf("node_modules/");
  return at < 0 ? "" : dir.slice(0, Math.max(0, at - 1));
};
const resolveDep = (dep, from) => {
  for (let base = from; ; base = parentOf(base)) {
    const dir = base ? `${base}/node_modules/${dep}` : dep;
    if (readPackage(dir)) return dir;
    if (!base) return undefined;
  }
};
const closure = (start) => {
  const seen = new Map(); // install dir -> package name
  const visit = (dir, name) => {
    if (seen.has(dir)) return;
    const pkg = readPackage(dir);
    if (!pkg) return;
    seen.set(dir, name);
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      const found = resolveDep(dep, dir);
      if (found) visit(found, dep);
    }
  };
  visit(start, start);
  return seen;
};
for (const [dir, name] of closure("mermaid")) names.set(dir, name);
for (const name of ["@lydell/node-pty", `@lydell/node-pty-${process.platform}-${process.arch}`, "@vscode/codicons", "@xterm/xterm", "electron"]) {
  if (readPackage(name)) names.set(name, name);
}

const licenceFile = (dir) => {
  const found = readdirSync(dir).find((file) => /^(licen[sc]e|copying|unlicense)(\.|$)/i.test(file));
  return found ? readFileSync(path.join(dir, found), "utf8").trim() : undefined;
};
// Code a package copied into its own files (Mermaid 13 does this with d3 and others) is credited only in a notices file it ships.
const noticesFile = (dir) => {
  const found = readdirSync(dir).find((file) => /^third[-_]?party[-_]?(notices?|licen[sc]es?)(\.|$)/i.test(file));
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
const unresolved = [];
const entries = [...names.entries()].sort((x, y) => x[1].localeCompare(y[1]) || x[0].localeCompare(y[0])).flatMap(([dir, name]) => {
  const pkg = readPackage(dir);
  if (pkg) return [{ dir, name, pkg }];
  const header = embedded.get(dir);
  if (header) return [{ dir, name, pkg: { version: "", license: "see notice" }, header }];
  unresolved.push(name);
  return [];
});
if (unresolved.length) {
  console.error(`No package.json and no licence header in the source maps for: ${unresolved.join(", ")}. If the package is no longer used (a stale map in out/), delete out/ and compile again; otherwise add a licence header or install the package so its package.json is found.`);
  process.exit(1);
}
const unknown = [];
for (const { dir, name, pkg, header } of entries) {
  const licence = licenceName(pkg);
  if (!header && licence === "UNKNOWN" && !licenceFile(path.join(modules, dir))) unknown.push(name);
  const repo = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url ?? pkg.homepage ?? "";
  lines.push("=".repeat(78), `${name} ${pkg.version ?? ""}`.trim(), `Licence: ${licence}`);
  if (repo) lines.push(`Source: ${repo.replace(/^git\+/, "")}`);
  lines.push("", header ?? licenceFile(path.join(modules, dir)) ?? `(${name} ships no licence file; its package.json declares ${licence}.)`, "");
  const bundled = header ? undefined : noticesFile(path.join(modules, dir));
  if (bundled) lines.push(`Third-party code inside ${name}:`, "", bundled, "");
}
if ([...names.values()].includes("@vscode/codicons")) {
  lines.push("=".repeat(78), "The icon font in this app is @vscode/codicons, (c) Microsoft Corporation, licensed CC-BY-4.0: https://creativecommons.org/licenses/by/4.0/", "");
}

// Not a package: the colour themes generated into desktop/shared/builtinThemes.ts.
lines.push(
  "=".repeat(78),
  "Colour themes from iTerm2-Color-Schemes",
  "Licence: MIT (each theme's copyright belongs to its author)",
  "Source: https://github.com/mbadolato/iTerm2-Color-Schemes",
  "",
  `Copyright (c) 2011 to Present Mark Badolato

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  ""
);

mkdirSync(path.join(root, "out", "desktop"), { recursive: true });
const target = path.join(root, "out", "desktop", "THIRD_PARTY_NOTICES.txt");
writeFileSync(target, lines.join("\n"));
console.log(`wrote ${path.relative(root, target)}: ${entries.length} packages`);
if (unknown.length) console.warn(`no licence field: ${unknown.join(", ")}`);
