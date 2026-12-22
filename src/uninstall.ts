// Run by VS Code as `node ./out/uninstall.js` after the extension is uninstalled (see package.json's
// "vscode:uninstall" script). No `vscode` module is available here.
import * as path from "path";
import { hostIdFor, otherLiveHosts, removeHooks, unregisterHost } from "./services/HookInstaller";

try {
  // out/ sits in the extension folder, whose parent is this editor's extensions folder.
  const id = hostIdFor(path.join(__dirname, ".."));
  unregisterHost(id);
  // Hooks are shared: another installed Argus (another editor, the desktop app) keeps them.
  if (otherLiveHosts(id).length === 0) {
    removeHooks();
  }
} catch {
  // Uninstall must not fail the extension's removal.
}
