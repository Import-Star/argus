import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

export interface DaemonLaunch {
  command: string;
  script: string;
  env?: Record<string, string | undefined>;
}

// The daemon outlives any one app, and the old one hands over to a newer build by starting that build's script
// with its own executable. So the desktop app runs a copy in ~/.claude/argus/daemon/<sha>.js (the app's own
// files stay unlocked for updates) on system Node 24+, the way the session hook runs. Without such a Node it
// falls back to the app's own binary acting as Node.
export function desktopDaemonLaunch(extensionRoot: string, home = os.homedir()): DaemonLaunch | undefined {
  const source = path.join(extensionRoot, "out", "chat", "daemon.js");
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(source);
  } catch {
    return undefined;
  }
  const sha = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const dir = path.join(home, ".claude", "argus", "daemon");
  const script = path.join(dir, `${sha}.js`);
  try {
    if (!fs.existsSync(script)) {
      fs.mkdirSync(dir, { recursive: true });
      const temp = `${script}.${process.pid}.tmp`;
      fs.writeFileSync(temp, bytes);
      fs.renameSync(temp, script);
    }
  } catch {
    return undefined;
  }
  // The core's own finder, so hooks and daemon agree on which Node to use.
  let node: string | undefined;
  try {
    const installer = createRequire(path.join(extensionRoot, "package.json"))("./out/services/HookInstaller.js") as { findNode(): string | undefined };
    node = installer.findNode();
  } catch {
    node = undefined;
  }
  return node ? { command: node, script } : { command: process.execPath, script, env: { ELECTRON_RUN_AS_NODE: "1" } };
}
