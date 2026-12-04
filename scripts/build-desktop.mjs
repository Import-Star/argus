// Bundles the Argus Desktop pieces to out/desktop/. Run after `tsc` (the extension itself is out/extension.js).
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

const bundles = [exthost];

if (watch) {
  await Promise.all(bundles.map(async (options) => (await context(options)).watch()));
} else {
  await Promise.all(bundles.map((options) => build(options)));
}
