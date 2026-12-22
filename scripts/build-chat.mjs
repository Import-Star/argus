import { readFileSync } from "node:fs";
import { context, build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));

const watch = process.argv.includes("--watch");

const host = {
  entryPoints: ["chat/host/index.ts"],
  outfile: "out/chat/host.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  sourcemap: true,
  logLevel: "warning",
  // The SDK is ESM and reads import.meta.url; the extension host loads CommonJS.
  define: { "import.meta.url": "__argusImportMetaUrl", __ARGUS_VERSION__: JSON.stringify(version) },
  banner: { js: 'const __argusImportMetaUrl = require("url").pathToFileURL(__filename).href;' }
};

const daemon = {
  ...host,
  entryPoints: ["chat/daemon/main.ts"],
  outfile: "out/chat/daemon.js",
  external: []
};

const webview = {
  entryPoints: ["chat/webview/index.tsx"],
  outfile: "out/chat/webview.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "preact",
  sourcemap: true,
  logLevel: "warning"
};

// The same chat UI as an ES module for other web apps (chat-ui/README.md). Preact is bundled in, so the host can use
// any framework; it mounts the chat with mountChat().
const library = {
  ...webview,
  entryPoints: ["chat/webview/mount.tsx"],
  outfile: "chat-ui/dist/index.js",
  format: "esm"
};

// Mermaid is large, so it is its own bundle, loaded only when a reply contains a diagram.
const mermaid = {
  entryPoints: ["chat/webview/mermaidEntry.ts"],
  outfile: "out/chat/mermaid.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  minify: true,
  logLevel: "warning"
};

mkdirSync("chat-ui/dist", { recursive: true });
copyFileSync("chat-ui/theme-plain.css", "chat-ui/dist/theme-plain.css");
// npm packs a LICENSE only from the package's own folder.
copyFileSync("LICENSE", "chat-ui/LICENSE");

// The package ships its own copy, which the host serves and names in mountChat's mermaidUrl.
const libraryMermaid = { ...mermaid, outfile: "chat-ui/dist/mermaid.js" };

if (watch) {
  await Promise.all([host, daemon, webview, library, mermaid, libraryMermaid].map(async (options) => (await context(options)).watch()));
} else {
  await Promise.all([build(host), build(daemon), build(webview), build(library), build(mermaid), build(libraryMermaid)]);
}
