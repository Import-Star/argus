// Bundles the Argus Desktop pieces to out/desktop/. Run after `tsc` (the extension itself is out/extension.js).
import { copyFileSync, mkdirSync } from "node:fs";
import { context, build } from "esbuild";

const watch = process.argv.includes("--watch");

// The extension host runs in an Electron utility process; the extension and chat bundle it loads are separate
// files and are not part of this bundle (it requires them at run time), and vscode comes from the shim.
const exthost = {
  entryPoints: ["desktop/exthost/entry.ts"],
  outfile: "out/desktop/exthost.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron", "vscode"],
  sourcemap: true,
  logLevel: "warning"
};

// jsonc-parser's "main" is a UMD file that requires its parts by relative path at run time, which a bundle can't resolve; its ESM build bundles fine.
const node = { mainFields: ["module", "main"], bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], sourcemap: true, logLevel: "warning" };

// Electron main process, and the preload of the window page (it may only require "electron").
// node-pty is native: it stays a file in node_modules (packaging unpacks it from the asar) and loads when a terminal opens.
const main = { ...node, external: ["electron", "@lydell/node-pty"], entryPoints: ["desktop/main/index.ts"], outfile: "out/desktop/main.js" };
const preload = { ...node, entryPoints: ["desktop/shell/preload.ts"], outfile: "out/desktop/preload.js" };

// The window page.
const shell = {
  entryPoints: ["desktop/shell/main.tsx"],
  outfile: "out/desktop/shell/shell.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "preact",
  sourcemap: true,
  logLevel: "warning"
};

mkdirSync("out/desktop/shell", { recursive: true });
copyFileSync("desktop/shell/index.html", "out/desktop/shell/index.html");
copyFileSync("desktop/shell/shell.css", "out/desktop/shell/shell.css");
// xterm.js (MIT): the terminal tabs' stylesheet.
copyFileSync("node_modules/@xterm/xterm/css/xterm.css", "out/desktop/shell/xterm.css");
// Codicons (CC-BY-4.0, Microsoft): the icon font for $(name) in labels and ThemeIcon.
for (const file of ["codicon.css", "codicon.ttf"]) {
  copyFileSync(`node_modules/@vscode/codicons/dist/${file}`, `out/desktop/shell/${file}`);
}

const bundles = [exthost, main, preload, shell];

if (watch) {
  await Promise.all(bundles.map(async (options) => (await context(options)).watch()));
} else {
  await Promise.all(bundles.map((options) => build(options)));
}
