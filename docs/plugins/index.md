---
title: Plugins
nav_order: 7
has_children: true
---

# Plugins

A plugin adds a tab to the Control Center, chips to session cards, extra steps when a session is archived, sections
in a chat's details pane, or a script inside Argus chats. Plugins are folders in `~/.claude/argus/plugins` that
Argus loads on startup; nothing is installed into VS Code.

## Installing one

Open the **Plugins** tab in the Control Center (**Argus: Browse Plugins**). It lists the plugins in the
marketplace file (`argus.plugins.marketplaceUrl`, by default `plugins/marketplace.json` in the Argus repo) next to
the ones you have. **Install** downloads the plugin's built archive, checks it against the sha256 in the marketplace
file, unpacks it into `~/.claude/argus/plugins/<id>` and reloads plugins. **Update** shows when the marketplace has a
newer version, and the tab's badge counts them. **Uninstall** deletes the folder. Argus only updates or removes
folders it installed; a plugin you cloned or symlinked in is listed but left alone.

The tab fetches the marketplace file only when you open it or click **Check for updates**. An entry needs an `https`
URL and a 64-character sha256; entries without them are ignored. **Install** stops if a folder with that id is
there and Argus didn't put it there.

Clicking **Install** counts as trusting the plugin, so Argus doesn't ask again. A plugin runs with the same access to
your machine that Argus has, so install only plugins you trust.

## Installing one by hand

For a plugin that isn't in the marketplace, put its folder in the plugins folder and build it. For a plugin in a git repo:

macOS and Linux:

```bash
mkdir -p ~/.claude/argus/plugins && cd ~/.claude/argus/plugins
git clone <plugin repo url> my-plugin
cd my-plugin && npm install && npm run build
```

Windows (PowerShell):

```powershell
New-Item -ItemType Directory -Force "$HOME\.claude\argus\plugins" | Out-Null
Set-Location "$HOME\.claude\argus\plugins"
git clone <plugin repo url> my-plugin
Set-Location my-plugin; npm install; npm run build
```

Then run **Argus: Reload Plugins**. Argus asks once per folder before loading a plugin for the first time,
because a plugin runs with the same access to your machine that Argus has.

To update a plugin, run `git pull`, `npm install` and `npm run build` in its folder, then **Argus: Reload
Plugins**.

## Configuring one

Plugin settings live under one key, keyed by plugin id, and work at user or workspace level:

```json
"argus.plugins.config": {
  "my-plugin": { "someSetting": "value" }
}
```

A plugin's manifest sets its defaults and its README should list its keys. `argus.plugins.paths` loads extra plugin folders from anywhere on disk,
which is how you run one straight from a checkout.

## Getting a plugin into the marketplace

The official plugins live in `plugins/<id>/` in the Argus repo. Run the **Publish Plugin** workflow
(`.github/workflows/publish-plugin.yml`) from `main` and give it the plugin's folder name. It builds and tests the
plugin, packs `argus-plugin.json`, `package.json`, `out/`, `media/` and `README.md` into `<id>-<version>.tar.gz`,
and attaches it to a `<id>-v<version>` GitHub release. It doesn't edit the marketplace file: the job summary prints
the `plugins/marketplace.json` entry (id, name, description, version, url, sha256, homepage), and the plugin shows in
the Plugins tab once a pull request adds that entry. That's why `marketplace.json` can be behind a plugin that is
in the repo. Bump `version` in the plugin's `argus-plugin.json` first: the workflow stops if that release exists.

To offer your own plugins, point `argus.plugins.marketplaceUrl` at your own file in the same format.

To write your own, see [Writing a plugin](writing.md) and the [API reference](api.md).
