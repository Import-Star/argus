// `npm run desktop [-- --folder <path>]`: builds the desktop bundles, then opens Argus Desktop on the compiled
// extension (run `npm run compile` first when the extension itself changed).
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const build = spawnSync(process.execPath, ["scripts/build-desktop.mjs"], { stdio: "inherit" });
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const electron = createRequire(import.meta.url)("electron");
// A parent that is itself Electron (VS Code's terminal, an extension host) can leave this set, and then the
// binary would run as plain Node instead of opening a window.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ["out/desktop/main.js", ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
