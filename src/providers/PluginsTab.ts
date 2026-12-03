import * as vscode from "vscode";
import { ArgusTab, TabHandle } from "../types";
import { compareVersions, fetchMarketplace, installPlugin, MarketplaceEntry, uninstallPlugin } from "../services/marketplace";
import { PluginHost, PLUGINS_DIR } from "../services/PluginHost";

type FromWebview =
  | { type: "ready" }
  | { type: "refresh" }
  | { type: "install"; id: string }
  | { type: "uninstall"; id: string }
  | { type: "reload" }
  | { type: "openFolder" };

// Lists plugins from the marketplace file (argus.plugins.marketplaceUrl) beside the installed ones. The marketplace
// is only fetched when this tab asks, so Argus makes no network call for it unless someone opens the tab.
export function createPluginsTab(
  extensionUri: vscode.Uri,
  plugins: PluginHost
): { tab: ArgusTab; attach(handle: TabHandle): void; disposables: vscode.Disposable[] } {
  let handle: TabHandle | undefined;
  let marketplace: MarketplaceEntry[] = [];
  let marketplaceError: string | undefined;
  let loading = false;
  let busy: string | undefined;

  const push = () => {
    const installed = plugins.installed().map((plugin) => {
      const entry = marketplace.find((candidate) => candidate.id === plugin.id);
      const updateTo = plugin.managed && entry && compareVersions(entry.version, plugin.version ?? "0") > 0 ? entry.version : undefined;
      return { ...plugin, updateTo };
    });
    handle?.post({ type: "plugins", marketplace, marketplaceError, loading, busy, installed });
    handle?.setBadge(installed.filter((plugin) => plugin.updateTo).length || undefined);
  };

  const refresh = async () => {
    loading = true;
    push();
    try {
      marketplace = await fetchMarketplace(vscode.workspace.getConfiguration("argus.plugins").get<string>("marketplaceUrl", ""));
      marketplaceError = undefined;
    } catch (error) {
      marketplaceError = error instanceof Error ? error.message : String(error);
    }
    loading = false;
    push();
  };

  const run = async (id: string, verb: string, action: () => Promise<void>) => {
    busy = id;
    push();
    try {
      await action();
      await plugins.reload();
    } catch (error) {
      void vscode.window.showErrorMessage(`Argus: could not ${verb} "${id}": ${error instanceof Error ? error.message : String(error)}`);
    }
    busy = undefined;
    push();
  };

  const tab: ArgusTab = {
    id: "plugins",
    title: "Plugins",
    order: 900,
    script: vscode.Uri.joinPath(extensionUri, "media", "plugins.js"),
    style: vscode.Uri.joinPath(extensionUri, "media", "plugins.css"),
    onMessage: async (message: unknown) => {
      const msg = message as FromWebview;
      switch (msg.type) {
        case "ready":
          push();
          if (!marketplace.length) {
            await refresh();
          }
          return;
        case "refresh":
          await refresh();
          return;
        case "install": {
          const entry = marketplace.find((candidate) => candidate.id === msg.id);
          if (entry && !busy) {
            await run(entry.id, "install", async () => plugins.trust(await installPlugin(entry, PLUGINS_DIR)));
          }
          return;
        }
        case "uninstall": {
          const local = plugins.installed().find((plugin) => plugin.id === msg.id && plugin.managed);
          if (!local || busy) {
            return;
          }
          const choice = await vscode.window.showWarningMessage(`Uninstall the plugin "${local.name}"? Its folder ${local.root} is deleted.`, { modal: true }, "Uninstall");
          if (choice === "Uninstall") {
            await run(local.id, "uninstall", () => uninstallPlugin(local.root));
          }
          return;
        }
        case "reload":
          await plugins.reload();
          return;
        case "openFolder":
          await vscode.env.openExternal(vscode.Uri.file(PLUGINS_DIR));
          return;
        default:
          return;
      }
    }
  };

  return {
    tab,
    attach(h: TabHandle) {
      handle = h;
    },
    disposables: [
      plugins.onDidReload(() => push()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("argus.plugins.marketplaceUrl")) {
          void refresh();
        }
      })
    ]
  };
}
