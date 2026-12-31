# Developing Argus

We encourage you to run Argus from source rather than only from the Marketplace. Argus is small and plain
TypeScript, so your own Claude Code agent can extend it to fit how you work: a new tab, a new session chip,
another CI provider, a different status bar item.

## Repo layout

```
package.json, src/, chat/, hooks/, skills/, media/  the core extension (importstar.argus-control-center)
plugins/<id>/, plugins/marketplace.json          official plugins and their marketplace list
api/index.d.ts                                    the plugin API (extension side)
api/webview.d.ts                                   the plugin API (webview side)
```

Each plugin is a folder in `~/.claude/argus/plugins`, loaded by the core at startup. Official plugins live in
`plugins/<id>/` here and are listed in `plugins/marketplace.json`, which the **Plugins** tab reads. Other plugins
live in their own repos. See [Writing a plugin](#writing-a-plugin).

To release an official plugin, bump `version` in its `argus-plugin.json`, merge, then run **Publish Plugin**
(`.github/workflows/publish-plugin.yml`) from `main` with the plugin's folder name. It builds and tests the plugin,
attaches `<id>-<version>.tar.gz` to a `<id>-vX.Y.Z` GitHub release and prints the `marketplace.json` entry in the
job summary. Add that entry in a pull request; the Plugins tab offers the new version once it merges.

The chat UI package (`chat-ui/`, `@importstar/argus-chat-ui` on npm) has its own version. Bump it in
`chat-ui/package.json`, merge, then run **Publish Chat UI** (`.github/workflows/publish-chat-ui.yml`) from `main`. See
[chat-ui/README.md](chat-ui/README.md#releasing).

## Build it

From the repo root:

```bash
npm install
npm run compile      # tsc for src, the hook's type-check, the chat bundles (scripts/build-chat.mjs)
                    # scripts call TypeScript 7 as node node_modules/typescript/bin/tsc: the ts-classic alias (TypeScript 5, used only by scripts/check-desktop-api.mjs) also installs a `tsc` bin that would shadow it
npm test             # node --test over test/*.test.ts
npm run package:vsix  # npx @vscode/vsce package --no-dependencies
npm run snapshots    # render the Sessions board, Settings and chat to out/snapshots/*.png (Playwright)
npm run build:chat-ui  # the chat UI package for web apps, with its types, to chat-ui/dist (chat-ui/README.md)
npm run docs:reference  # regenerate docs/settings.md and docs/commands.md from package.json
```

A plugin builds from its own folder with `npm install && npm run build`. It is never packaged.

## Run it locally

Requirements: Node.js 24+ (the hook runs TypeScript natively), the `code` CLI on your PATH, and this repo cloned.

**1. Extension Development Host (fast loop while editing).** Open the repo folder in VS Code and press `F5` (**Run
Argus**). A second VS Code window opens with your build of the core loaded, and it loads the plugins in
`~/.claude/argus/plugins` like any other window. `npm run watch` in a terminal recompiles the core on save;
reload the host window (`Ctrl+R`) to pick up changes.

**2. Install as your daily extension.** From the repo root:

```bash
./install-local.sh      # macOS / Linux
./install-local.ps1     # Windows
```

These run `npm install`, `npm run compile` and `npm run package:vsix`, then
`code --install-extension argus-control-center-<version>.vsix --force`. Plugins are separate: clone them into
`~/.claude/argus/plugins` and build each one there.

After either script, run `Developer: Reload Window`. If you also installed Argus from the Marketplace, disable
one copy so the two do not both register the same commands.

Run **Argus: Set Up Session Tracking** once per machine. After you change `hooks/session-tracker.ts`, reload the window: Argus copies the new script to `~/.claude/argus` on startup. Re-run setup only when you change which events are hooked (`EVENTS` in `HookInstaller.ts`); Argus shows a warning when that's needed.

After you rebuild, an F5 window sees a different chat daemon build and asks the old one to restart once its chats are
idle. To force it now, kill the process listed in `~/.claude/argus/chat-daemon.json`.

## Working with an agent

Point your Claude Code session at the repo and it will pick up [CLAUDE.md](CLAUDE.md), which describes the
layout and the rules. A good loop:

1. Ask the agent for a change ("add a session chip for X", "write a plugin that shows Y").
2. It edits, then runs `npm run compile` and `npm test` (or `npm run build` in a plugin folder).
3. You press `F5` or run the install script and try it. For a plugin change, **Argus: Reload Plugins** is enough.

Ask it to keep changes small and to update the README and add a `changes/` entry when behaviour changes.

## Chat daemon: options for hosts other than VS Code

The VS Code extension uses the defaults; these exist so another host (the desktop app) can reuse the same code.

- **`ARGUS_CHAT_SOCKET`** replaces the daemon's socket or pipe path. It is for tests and isolated runs: pair it with
  a temporary `HOME` / `USERPROFILE`, because the info and log files stay under `~/.claude/argus`. `test/daemonHandover.test.ts`
  starts the built daemon this way and never touches the real one.
- **`ChatDeps.daemonLaunch`** (`{ command, script, env? }`) chooses how the daemon is started. The default is
  `process.execPath` running `out/chat/daemon.js` with `ELECTRON_RUN_AS_NODE=1`. When set, the hello frame also
  carries `executable`, and an older daemon hands over by starting `script` with it (default: its own `process.execPath`).
- **Build order** is by `version` (injected from `package.json` by `scripts/build-chat.mjs`) and only then by file
  mtime (`src/chat/buildOrder.ts`), so an older version installed later never replaces a newer daemon. `version` is
  in the hello frame and result; `DAEMON_PROTOCOL` stays 2 because the new fields are optional. The `busy` op (which
  sessions are working) was added the same way; the desktop updater uses it (see Auto-update).
- **`ChatDeps.pickFolder`** asks for a folder when a new chat starts with no workspace folder open; `undefined`
  cancels. Without it the chat starts in the home folder.
- **Host markers**: each Argus host writes `~/.claude/argus/hosts/<id>.json` (`registerHost` in `HookInstaller.ts`).
  `src/uninstall.ts` computes the same id (from the extensions folder), unregisters, and removes the Claude Code hooks
  only when `otherLiveHosts` finds no other host whose install folder still exists. A development host (F5) does not register, since its folder is a source checkout that never goes away.

## Desktop app

Argus can also run as a standalone Electron app that loads the same compiled extension (`out/extension.js`,
`out/chat/host.js`) on its own implementation of the `vscode` API. Everything lives under `desktop/`; the core must
not import from it (the one exception is the vscode-free `src/desktopHost.ts`, which reads a global symbol the
desktop extension host sets, so the core can pass the desktop's daemon launch and folder picker into `ChatDeps`).
It is released with the extension (same version and tag); see "Packaging Argus Desktop" and "Releasing" below.

- `desktop/shim/` is the `vscode` module, one file per namespace (`window.ts`, `workspace.ts`, `commands.ts`,
  `config.ts`, `storage.ts`, `env.ts`, `webviews.ts`) plus `types.ts` (`EventEmitter`, `Uri` from `vscode-uri`,
  `Range`, ...). `index.ts` builds the single `vscode` object. Every namespace is a Proxy: a function the shim lacks
  throws "vscode.window.x is not available in Argus Desktop" and logs it, a missing `onDid*` event never fires,
  and every class and enum `@types/vscode` declares exists (classes the shim lacks throw when constructed).
  `vscodeApi.json` is generated from `@types/vscode` by `node scripts/check-desktop-api.mjs --write-api`;
  a test fails when it is out of date.
- `desktop/shim/implemented.json` lists the `@types/vscode` symbols the shim `implemented` and the ones that are
  `stubbed` (present but a placeholder, never throwing, until a later phase: now only the terminal).
- `desktop/exthost/` runs in an Electron utility process, one per window. `host.ts` installs the `require("vscode")`
  hook, builds the `ExtensionContext`, requires `out/extension.js` and calls `activate()`. It only needs a
  `Transport` (`bridge.ts`), so `test/desktopExthost.test.ts` runs the real compiled extension in plain node against a
  fake main process. Calls for the window page (`{ ui: true }`) wait until the page sends `shell.ready`;
  `webview.postMessage` waits until the panel's page has loaded.
- Values the core reads synchronously (`window.state.focused`, panel `active`/`visible`, settings,
  `workspaceFolders`, the `globalState`/`workspaceState` mementos) are local copies, updated before the matching
  event fires. The main process owns the shared state and settings, and answers `state.update`, `settings.update`,
  `secrets.*`, `ui.showMessage`, `dialog.*`, `shell.openExternal` and `command.execute` requests.
- `node scripts/build-desktop.mjs` bundles the desktop code to `out/desktop/` (part of `npm run compile`).
- `desktop/main/` is the Electron main process (`index.ts`, bundled to `out/desktop/main.js`). It opens one window per folder,
  starts an extension host for each with `utilityProcess`, and owns the shared state: `globalState` and `workspaceState` (JSON
  in the user data folder, atomic writes), user settings (`settings.json` there; workspace-scope `argus.*` keys are read
  from and written to `<folder>/.vscode/settings.json`, and only the changed key is edited, so comments and formatting are kept; a file that can't be parsed is refused, not overwritten), secrets
  (`safeStorage`), native dialogs (`modal: true` messages, open/save/folder), the clipboard and `shell.openExternal`.
  The pieces that don't need Electron (`webviewProtocol.ts`, `settingsStore.ts`, `secretStore.ts`, `jsonFile.ts`,
  `logFiles.ts`) are tested in `test/desktopMain.test.ts`. `--folder <path>` opens the window on that folder; with no
  folder the board shows every session. Output channels are also written to `<userData>/logs/*.log`.
- `desktop/shell/` is the window page (Preact, `main.tsx`, bundled to `out/desktop/shell/`) served from the
  `argus-shell://` protocol: a tab strip, one `<iframe>` per webview panel, toasts with buttons and a Logs tab.
  `preload.ts` is its only link to main. Each panel is a cross-origin iframe on `argus-webview://<panel-id>/`; the
  protocol handler (`main/webviewProtocol.ts`) inserts a start-up script as the first child of `<head>`, before the
  page's CSP `<meta>` (so it needs no nonce), which defines `acquireVsCodeApi` over `parent.postMessage`, and serves files
  only under the panel's `localResourceRoots` (403 otherwise, links that leave a root included). Iframes stay in place
  and are hidden with `visibility:hidden`; panels without `retainContextWhenHidden` are rebuilt when shown.
- Theme: `desktop/shared/theme.ts` holds the `--vscode-*` variables the pages read, with Dark Modern and Light Modern
  values, set on the shell and in every iframe and following the OS theme. A test fails when a page uses a variable
  that is missing there. `shared/themeCatalog.ts` turns the built-in theme named by `argus.desktop.theme` into the same
  variables plus terminal and code colours; `shared/builtinThemes.ts` is generated by `scripts/desktop-themes.mjs`.
- `desktop/exthost/daemonLaunch.ts` copies `out/chat/daemon.js` to `~/.claude/argus/daemon/<sha>.js` and runs it with
  system Node 24 or newer (the core's `findNode`), falling back to the app's own binary as Node.

- **Shell UI (Phase 2).** Everything the extension draws goes over the bridge as events, all prefixed by what they are
  about, and everything the user does comes back as an event; main only forwards them (the two name lists in
  `main/index.ts`). The pure parts are in `desktop/shared/` (usable by the shim, the page and main, tested in
  `test/desktopShell.test.ts`):
  - `whenClause.ts`: the `when` evaluator. It handles `true`/`false`, a bare key, `!`, `==`, `!=`, `=~ /re/flags`, `in`,
    `&&`, `||` and parentheses; a clause it cannot parse is false. Keys come from `setContext`, the page (`view`, `viewItem`,
    `isMac`, ...) and `config.<setting>`. A test parses every `when` in `package.json`.
  - `menus.ts`: `contributes.menus` (groups, `name@order`, `navigation`/`inline` as buttons) and the palette list
    (`contributes.commands`, minus `commandPalette` entries whose `when` fails). `keybinding.ts`: `contributes.keybindings`
    plus the built-in shortcuts (Ctrl/Cmd+Shift+P or F1 palette, Ctrl/Cmd+W close tab, Ctrl/Cmd+B sidebar), per platform.
    `quickFilter.ts`, `codicon.ts` (`$(icon~spin)`), `statusBarOrder.ts`.
  - Shortcuts: main catches them with `before-input-event` (so they work with a webview iframe focused) and sends
    `shell.key`; the page also listens for keydown itself. Playwright's own keyboard skips `before-input-event`, so tests
    press shortcuts with `shortcut()` in `test/desktop/harness.mjs` when a frame may have the focus.
  - Status bar (`shim/statusBar.ts`, `shell/statusbar.tsx`): the shim keeps each item and sends the whole item on change
    (`statusbar.set`); a click comes back as `statusbar.click` and runs the command in the host, arguments included.
  - Sidebar tree (`shim/tree.ts`, `shell/views.tsx`, `shell/treeModel.ts`): the page asks for children by handle
    (`tree.event` `children`/`item`, answered with `tree.reply`). Handles stand for the provider's element objects, so tree
    commands get the originals; a full refresh keeps handles for the last two generations, a per-element
    `onDidChangeTreeData` refreshes just that row. The page remembers what is open by a path of ids/labels, not by handle.
    Only `ThemeIcon` icons are drawn (file/URI icons need the media folder served to the page; they show no icon).
  - Quick pick, input box, folder pick (`shim/quickInput.ts`, `shell/quickinput.tsx`): one overlay, items sent as handles,
    the caller gets its own objects back. `showInputBox` validation runs in the host, newest answer wins; an accept with a
    failing validation is refused. The command palette is a quick pick the page owns. `createInputBox` is not implemented.
  - `withProgress` (`shim/progress.ts`): a toast with a bar (and Cancel) for `Notification`; `Window`, source control and
    view locations show a spinner in the status bar. Native notifications (`main/notifications.ts`): a non-modal message
    shown while the window is not focused also goes to the OS; clicking it focuses the window. `ARGUS_DESKTOP_NO_NOTIFICATIONS=1`
    switches that off (the tests set it).
  - Icons are `@vscode/codicons` (CC-BY-4.0, Microsoft), copied to `out/desktop/shell/` by `build-desktop.mjs`. Credit them
    in the About box and README (PR5).
  - Right-click in a webview: the start-up script catches `contextmenu`, merges `data-vscode-context` from the element up
    through its ancestors (the nearest wins) and sends it with the position and whether the target is editable or has a
    selection (a `contextmenu` frame message, shown by `showWebviewMenu` in `shell/main.tsx`). The page shows
    the `webview/context` entries whose `when` passes (the merged keys plus `webviewId`, the view type) and then
    Cut/Copy/Paste/Select All, unless the context sets `preventDefaultContextMenuItems`. A command gets the merged object as
    its argument. The editing items run `webContents.cut/copy/paste/selectAll` in main (`shell.edit`), because Electron has
    no default menu. The page's own right-click does the same for text fields and selections.
- **Tray and close to tray** (`main/tray.ts`, `main/index.ts`). The tray icon (`media/icon.png`) has Show, a disabled
  "N need you" line and Quit. The count comes from the status bar item the core already shows
  (`AttentionStatusBar`: text `$(bell-dot) N need you ...`): main sees every `statusbar.set` / `statusbar.dispose` event
  and `attentionCount` reads the number from the visible item whose text matches, so the core is unchanged (if that text
  changes, `test/desktopLayout.test.ts` and the smoke test fail). `argus.desktop.closeToTray` (default on, off on macOS) makes
  closing the window hide it instead; the extension host and the chats keep running, and Quit in the tray (or the OS
  quitting the app) ends them. Tests can read the tray through `globalThis.__argusDesktopTray()` in main.
- **Desktop-only settings** (`desktop/package.desktop.json`, `shared/desktopPackage.ts`). Its `contributes.configuration`
  is merged into the extension's when the desktop extension host starts, so the Settings tab lists them (here only) and
  `getConfiguration` has their defaults. `defaultByPlatform` overrides a default per Node platform. They use the
  `argus.desktop.*` prefix so the Settings tab groups them under "Desktop" and settings import/`argus.*` handling work
  unchanged.
- **Saved layout and lazy restore** (`shared/layout.ts`, `main/layoutStore.ts`, `shim/webviews.ts`). Per window (one file
  per folder, `<userData>/layouts/<sha-of-folder>.json` (the hash is of the case-folded folder path, so the same folder spelled with a different drive letter case is one workspace; File > New Window opens an extra no-folder window with its own numbered state, `blank-N`)): `{ "version": 1, "active": 0, "tabs": [{ "viewType", "title", "state", "index" }] }`,
  `state` being the webview's latest `setState` value (the page sends it as a `state` frame message, main keeps the latest
  in the panel's entry and the host in its record). It is written 1s after any change (an event the window handles without a reply, so a hard kill or a shutdown that skips `before-quit` loses at most the last second; `test/desktop/restore.mjs` kills the app to check), and finally when the window closes:
  `ExtensionHost.dispose` calls `saveLayout()` BEFORE `deactivate()` and the `context.subscriptions` (ChatManager.dispose
  closes every panel); that save freezes the store in the host and in main, so the disposal that follows cannot write an
  empty layout. On launch main passes the layout in `init`; the shim creates one real `Tab` per saved tab straight away
  (`input instanceof TabInputWebview`, the same object on every read of `tabGroups.all`; ChatManager compares them) and the
  page shows them as tabs. Nothing is restored until a saved tab is first shown: the page reports `webview.viewState`, and
  the host builds a panel for that record (same id, same Tab) and calls the serializer's `deserializeWebviewPanel(panel,
  state)`. The saved active tab is shown at launch, so it is restored then; `workbench.action.openEditorAtIndex` moves the page
  to a tab and so restores it too. A serializer that registers late (plugins load asynchronously) is asked when it
  appears; a saved tab with no serializer after 30 s is closed. A restore is logged ("restoring argusChat tab ...").
  Main starts the Control Center itself only when the layout has no Control Center tab.
- **VS Code commands mapped** (`command.execute` in `main/index.ts`): `workbench.action.openSettings` opens the Settings tab (its
  query is ignored: the tab has no way to take one), `openSettingsJson` opens `userData/settings.json` in the editor (creating `{}` first when it is missing), `openEditorAtIndex`
  focuses that tab, `focus*EditorGroup` does nothing (there is one group). `vscode.openFolder` opens the folder in a new
  window, or focuses the window that has it (see Several windows below).
- **Renderer crash recovery.** On `render-process-gone` main reloads the window page. A new page sends `shell.ready` again;
  main then answers any request the old page still owed with "dismissed", sends `shell.init`, and the shim's `resend()`
  replays everything the page shows: status bar items, tree views, context keys, and every tab in order (`webview.create`
  with `replay: true` and the active flag, then its html and icon; a webview page starts from its last `setState` value,
  which main keeps). Messages posted to the old page are lost; posts waiting for the reloaded page are kept. Quick picks and
  progress toasts that were open are not replayed.
- **Several windows in one process** (`main/index.ts`, `main/appWindow.ts`, `main/hostHub.ts`). `app.requestSingleInstanceLock()`
  makes the app single-instance per user data folder; a second launch hands its command line (`--folder`, `argus://` links) to
  the running process and exits. `index.ts` keeps the windows (keyed by folder, compared the way the file system does) and
  the app-wide pieces; `AppWindow` is one window: its `BrowserWindow`, its own utility-process extension host scoped to its
  folder, its own `workspaceState` (`workspaceState/<sha>.json`), layout (`layouts/<sha>.json`), settings view (user file plus
  that folder's `.vscode/settings.json`), panel table, status bar items and log files (`logs/<sha>/<channel>.log`, or
  `logs/no-folder/`). A log file is capped at 5 MB: it moves to `<name>.log.1` (replacing the last one) and starts again.
  - What is shared: main owns `globalState`, the user `settings.json` and the secrets, and `HostHub` tells every OTHER window's
    host when one changes them (`state.changed` for global keys, `settings.changed` for user-scope settings, `secrets.changed`;
    the host that made the change has it locally already). Every window page also gets the flat settings for `config.*`
    `when` keys. Workspace state and workspace-scope settings stay inside their window. External edits of `settings.json`
    are still caught by each window's file watcher.
  - Opening the same folder twice focuses the existing window. `vscode.openFolder` (the core's "open in new window") always
    goes to `openFolder()` in `main/index.ts`. A folder the USER picks in a window (start screen, sidebar header menu,
    File > Open Folder... / Open Recent, the palette commands in `desktop/package.desktop.json`) goes through
    `openFolderFrom()`: `decideOpen()` in `shared/folders.ts` chooses focus-existing / reuse / new / ask (the native "This
    Window / New Window / Cancel" box, or `argus.desktop.openFolderIn`). Reusing a window means a new `AppWindow` with
    `replaces` (same bounds), then `closeReplaced(true)` on the old one (`openFolderFrom`/`closeFolderOf` call `confirmUnsaved()` first, so it does not ask again; it never hides to the tray);
    Close Folder is the same with no folder. The window page has no request channel to main: it sends events
    (`folders.open`, `folders.pick`, `folders.close`, `folders.reveal`, `folders.removeRecent`, `folders.clearRecent`) and main
    pushes `recent.changed` (and `recent`, `folderLabel` in `shell.init`) to every window. The start screen / header /
    folder menu are `shell/folders.tsx`; an empty window opens with the Welcome tab "pinned" in front (`welcomePinned`; the pin lapses 2.5s after start-up, `startPinned()`, and editor, terminal and log opens release it at once)
    so the board's own reveal and restored tabs do not cover it. The folder menu is a shell-owned quick pick
    (`openShellPick`, `ShellPick`) with no extension host round trip. Window titles come from `AppWindow.title()`
    (`windowTitleFor()` with `label()`; the page's own `<title>` is ignored). The recent file holds `{kind: "folder"|"workspace", path}`
    entries (`shared/recentList.ts`; the older plain-string form still loads; `recent.list()` returns folders only).
    **Workspaces.** An `AppWindow` holds `entries` (the folders as the `.code-workspace` lists them, `shared/workspaceFile.ts`: JSONC
    parse, relative paths, single-key edits), `folders` (the ones that exist; `folder` is the first), `codeWorkspace` and `untitled`.
    Its `slot` (workspace file, else folder, else `blank:n`) is what `openFolder()` looks a window up by, so the `windows` map is by
    window id. The key of the saved layout, `workspaceState`, bounds and slot is `workspaceKey(file)` (the file's path, case-folded
    like a folder's). Add Folder in a one-folder window writes an untitled workspace under `<userData>/Workspaces/<id>/` and
    `moveTo()` carries the window over WITHOUT restarting the host: it copies `layouts/<old>.json` and the workspace state
    to the new key, swaps `layoutStore`/`workspaceState` (late debounced saves land in the new ones), then `foldersChanged()`
    sends `folders.changed` to the host (the shim's `applyFolders` fires `onDidChangeWorkspaceFolders`; the core's
    `SessionStore` refreshes on it, and `windowFilter()` already matches a session inside ANY folder), `workspace.changed` to the
    page, sets the title and restarts the settings watchers. `SettingsStore` reads the workspace scope from the file's
    `settings` key and keeps each folder's `.vscode/settings.json` separately (`folders` in the snapshot, `update("folder", ...)`),
    which the shim's `getConfiguration(section, scope)` layers on top for a resource inside that folder. The file is watched like the
    settings files (`syncWorkspaceFile()`). Save Workspace As / unsaved-workspace prompt: `saveWorkspaceAs()`, `confirmUntitled()`
    (part of `confirmUnsaved()`). Events from the page: `folders.pickWorkspace`, `folders.add`, `folders.remove`, `folders.saveAs`.
    Recent folders are `recentFolders.json` (10, newest first); window bounds are saved per folder in `windowBounds.json` (a position no
    screen shows any more is dropped). A new window with no saved bounds is offset from the focused one.
  - Closing: with close to tray on, only the last visible window hides; closing one of several really closes it, and its host
    saves the layout and stops. Quitting stops every host (3 s limit) after each has saved its layout.
  - Tray: the "N need you" count is the sum over all windows.
- **Explorer** (`shared/explorer.ts`, `main/explorer.ts`, `shell/explorer.tsx`). `ExplorerModel` (pure, lazy: `load`, `toggle`, `reveal`,
  `rows()`) is the page's tree. The page asks main for one directory at a time (`explorer.list {seq, dir}` answered by
  `explorer.listed`); `listDirectory` applies `argus.desktop.explorer.exclude` (picomatch on the path under the folder) and flags
  git-ignored names with `git check-ignore --stdin -z` (dimmed, not hidden). `explorer.watch {dirs}` is the set of open directories;
  `ExplorerService` keeps one recursive `fs.watch` per workspace folder on Windows and macOS (one handle serves every open directory, so nothing is held open that git or a shell needs to rename) and one non-recursive `fs.watch` per open directory on Linux, and sends a debounced `explorer.changed`, which also invalidates the Go
  to File cache. The operations (`explorer.create`, `rename`, `delete` with a `dialog.showMessageBox` confirm and `shell.trashItem`,
  `copyPath`, `reveal`, `terminal`) check every path is inside one of the window's folders; errors come back as `explorer.error`.
  Open folders and the section's state are saved with `explorer.state` in the window's workspace state (key
  `argus.desktop.explorer`), not in the layout file. The section is stacked above the extension's tree views in `Sidebar`.
  `argus.desktop.newTerminal` takes an optional folder (Open in Terminal). Tests: `test/desktopExplorer.test.ts`, the Explorer part of
  `test/desktop/files.mjs`.
- **Go to File (Ctrl/Cmd+P)** (`main/fileIndex.ts`, `shared/fuzzy.ts`, `shell/quickopen.tsx`). Main builds the list with the shim's
  `findFilePaths` (git's list in a repository, a walk elsewhere; `INDEX_EXCLUDE`, cap `INDEX_CAP` = 50,000, `FileIndex` caches it per
  window and rebuilds when it is older than 2 s). The page sends `files.request {seq}`; main answers `files.list` twice, the cached
  list at once (`building: true`) and the rebuilt one after, each with the recent files (workspace state key
  `argus.desktop.recentFiles`, fed by `editor.open`, by `editor.focus` (an already-open file shown again) and by a user tab activation (`editor.viewState` active, ignored for 3 s after `shell.ready` so restored tabs don't count), never by a restored or replayed tab). The page matches with `fuzzyMatch`/`rankFiles`
  (a DP over the letters: word starts and runs score, the file name outranks the path) and shows the best 200 in a shell-owned
  pick whose `ShellPick.search` makes the items for what is typed (so `openShellPick` does no filtering there). Accepting runs
  `argus.desktop.openInEditor` with the file and, for `file:line`, the 1-based line and column. The shortcut is a built-in keybinding
  (`argus.desktop.quickOpen`, `ctrlcmd+p`); the File menu entry only shows it (`registerAccelerator: false`). Tests:
  `test/desktopFiles.test.ts`, `test/desktop/files.mjs`.
- **`argus://` links** (`shared/argusUri.ts`). `argus://new-agent?...` parses with authority `new-agent` and an empty path, but
  the extension's handler checks `uri.path === "/new-agent"`, so `rewriteArgusUri` moves the authority into the path
  (`argus:///new-agent?...`); the shim does the same on delivery. Links arrive from the command line (Windows/Linux, also in a
  second launch's argv) or `open-url` (macOS) and go to the window whose folder is (or contains) the link's `cwd`/`folder`
  parameter, else the focused window. A link that arrives before the host has activated waits. On macOS the scheme comes from Info.plist (`protocols` in the builder config), registered when the app is installed. Elsewhere it is registered with the
  OS (`setAsDefaultProtocolClient`) ONLY when `app.isPackaged`, so development and test runs never change OS settings.
- **Settings import** (`main/settingsImport.ts`). On the first run (no `settings.json` in the user data folder and no recorded
  answer) the first window asks once, with a toast (Import / No thanks), whether to copy the `argus.*` keys from VS Code's user
  `settings.json` (Windows `%APPDATA%/Code/User`, macOS `~/Library/Application Support/Code/User`, Linux
  `$XDG_CONFIG_HOME` or `~/.config/Code/User`; also `Code - Insiders`, the stable file wins a key). JSONC is read; the keys are
  written one by one through the settings store, so the user file keeps its formatting. The answer is saved in `globalState`
  (`argus.desktop.settingsImportAnswered`). Dismissing the toast without a choice asks again next time.
- **Login-shell PATH** (`main/loginShell.ts`). Before the windows start, on macOS and Linux, main runs `$SHELL -ilc` with
  `execFile`, a 5 s timeout and a sentinel-delimited `printf` of `$PATH`, and puts its entries in front of `process.env.PATH`
  (hosts inherit it). Any failure is silent; Windows does nothing.
- **Editor** (`shim/textDocument.ts`, `shim/editors.ts`, `shim/tabs.ts`, `shell/editor.tsx`). The extension host owns every
  document; the window page shows one CodeMirror 6 view per tab and reports what the person does. Documents keep their text
  with `\n` breaks and remember the file's line ending (the line ending most lines use) and BOM: `getText`, offsets and change
  texts use the file's own ending (`\r\n` counts as two), and a save writes it back. Tabs live in one registry
  (`shim/tabs.ts`: group, active tab, `tabGroups`, layout snapshot); webview panels and editors register an entry with what
  the layout keeps of them and how to replay them to a reloaded page. A saved editor tab is `{ kind: "editor", viewType:
  "argus.editor", title, uri }`: on launch it is a `TabInputText` tab at once, its file is read right after, and a file that
  is gone drops the tab. Dirty text is not restored.
  - Wire: host to page `editor.open` (text, version, language, read-only, selections; also the replay after a page reload),
    `reset` (the host's text wins: a reload from disk, or an edit based on an old version), `edit`, `saved`, `select`, `focus`,
    `close`. Page to host `editor.change` (`base` version + edits as line/character ranges, from CodeMirror's changes),
    `selection`, `visible` (throttled, 150 ms; content changes are never dropped), `viewState`, `saveRequest`, `closeRequest`.
    The page only closes an editor tab when the host says `editor.close`, because the host asks about unsaved changes.
  - Local copies: text, version, `isDirty`, `selection(s)`, `visibleRanges`, `activeTextEditor` and the tab's `isDirty` are updated
    before `onDidChangeTextDocument` / `onDidChangeTextEditorSelection` / `onDidChangeActiveTextEditor` fire.
    `activeTextEditor` is undefined while a webview or the Logs tab is in front (the page reports leaving an editor; the host clears it after 60 ms unless another tab takes the front).
  - Save: Ctrl/Cmd+S (built-in keybinding `argus.shell.save`) or `document.save()` sends the text to main (`file.write`), which
    writes a temporary file beside the target and renames it over it (`main/atomicWrite.ts`: symlinks are written through,
    permissions kept, in-place write if the rename is refused). A save of an untitled document asks for a path, closes the
    untitled document and opens the file in a tab. Closing a dirty tab asks with a native dialog (Save / Don't Save / Cancel).
    Closing a window that really closes, and quitting, ask once for all unsaved tabs (Save All / Don't Save / Cancel; Cancel keeps the window or app). Undoing back to the saved text makes the tab clean. A save over a file that changed on disk since it was read asks (Overwrite / Discard My Changes / Cancel). An external change reloads a clean document (a watcher on the file's folder,
    100 ms debounce, one `onDidChangeTextDocument` with a full-range change) and leaves a dirty one alone. Files under the app's
    install folder are read-only when the app is packaged.
  - Documents opened without a tab (`openTextDocument` alone) are cached and closed (`onDidCloseTextDocument`) a minute after
    last use. Binary files (a NUL in the first 8 KB) are refused. The tab is the document: reopening a file focuses its tab.
  - Languages (`shared/languages.ts`): markdown, json/jsonc, typescript/javascript (+react), yaml, shellscript, python, plain text;
    code colours from the theme (`shared/theme.ts`), everything else from the `--vscode-*` variables. Commands: `argus.desktop.openFile`
    (palette, Ctrl/Cmd+O) and the unlisted `argus.desktop.openInEditor <path>`.
  - `ARGUS_DESKTOP_EVENT_PROBE=1` makes the extension host log one `probe: ...` line per document/editor event
    (`exthost/probe.ts`); `test/desktop/editor.mjs` reads them from the Argus Desktop log.
  - Licences for the PR5 About box: CodeMirror 6 (`@codemirror/*`, `@lezer/*`, `codemirror`) MIT; picomatch MIT.
- **`workspace.findFiles`** (`shim/findFiles.ts`): per workspace folder (or the RelativePattern's base),
  `git ls-files -s --cached --others --exclude-standard -z` (submodules and untracked nested repos are listed from inside) (`execFile`, 60 s limit; deleted tracked files dropped), or when that
  fails (not a repository, no git) a directory walk that skips `node_modules` and `.git`. Both are matched with picomatch
  (`dot: true`, case-insensitive on Windows and macOS) against the path relative to the base; `exclude`, `maxResults` and the
  cancellation token are honoured (a walk also prunes directories the exclude matches). `undefined`/`null` exclude excludes
  nothing (there is no `files.exclude` setting).
- **Dialogs** (`shared/dialogs.ts`): `showOpenDialog`/`showSaveDialog` options map to Electron's: filters (`"*.md"`/`".md"`/`"md"`,
  empty list = all files), `defaultUri`, `title`, `openLabel`/`saveLabel`, `canSelectMany`. Windows and Linux can't show a dialog that
  picks files and folders: asking for both shows the folder picker there.
- **Terminals** (`shim/terminals.ts`, `main/terminals.ts`, `shell/terminal.tsx`, `shared/terminal.ts`). `window.createTerminal`
  (a name, `(name, shellPath, shellArgs)` or `TerminalOptions`: `name`, `cwd` string or Uri, `env` with `null` removing a
  variable, `strictEnv`, `shellPath`, `shellArgs`, `hideFromUser`; `iconPath`, `color`, `isTransient` and `location` are accepted
  and ignored; every terminal lives in the panel), `Terminal` (`name`, `processId`, `creationOptions`, `exitStatus`, `state`, `sendText`,
  `show`, `hide` (no-op), `dispose`; one object per terminal for its whole life), `window.terminals`, `activeTerminal`,
  `onDidOpenTerminal`, `onDidCloseTerminal` (`exitStatus` is set first: reason Process 2, User 3 for closing the tab,
  Extension 4 for `dispose()`), `onDidChangeActiveTerminal`, `onDidChangeTerminalState` (first keystroke from the person).
  An `ExtensionTerminalOptions` (Pseudoterminal) throws "not available": the core and the three plugins don't use one.
  - **Processes live in the main process** (never in the extension host or the page). One `TerminalManager` per window: it
    resolves the launch (`shared/terminal.ts`: `shellPath` from the extension, else the setting `argus.desktop.terminal.shell`
    + `argus.desktop.terminal.args` (desktop only, in `package.desktop.json`), else `$SHELL` on macOS (with `-l`) and Linux,
    on Windows `pwsh` if it is on PATH, else `powershell.exe`; environment = the app's (which already has the login-shell
    PATH) + the extension's, minus `ELECTRON_RUN_AS_NODE`, plus `TERM=xterm-256color`, `COLORTERM`, `TERM_PROGRAM=Argus`;
    folder = `cwd`, else the window's folder, else home, and a missing folder falls back), starts the pty, batches output
    (6 ms) to the page, keeps the last 200 000 characters so a reloaded page can redraw, and reports exits.
  - **Wire.** Host to page: `terminal.open` (`id`, `title`, `active`; with `replay` and main adds `buffer` for a reloaded page),
    `focus`, `close`. Host to main: request `terminal.create` (`{id, spec}`, answers `{pid}`; it waits for the page like every UI
    call so the tab exists first), `terminal.write` (sendText), request `terminal.kill`. Main to page: `terminal.data`,
    `terminal.exit`. Main to host: `terminal.exit` (`code`), `terminal.interacted`. Page to main: `terminal.input`,
    `terminal.resize`, `terminal.focused`. Page to host: `terminal.viewState`, `terminal.closeRequest`. Keystrokes and output
    never pass through the extension host.
  - **Ending.** Closing the terminal's entry in the panel list, `dispose()`, closing the window and quitting kill the process **tree** (`killProcessTree`:
    `taskkill /T /F` on Windows, descendants then root with SIGKILL elsewhere, then `pty.kill()`). A process that exits with
    code 0 removes its entry from the panel list; any other code keeps the entry with "[Process exited with code N]" until it is closed (the
    extension host already saw `onDidCloseTerminal`). Panel terminals are not in `tabGroups` (showing one leaves `activeTextEditor` alone) and not in the
    saved layout: nothing is restored after a relaunch.
  - **Keys.** While a terminal has the focus the shell gets the keys: Ctrl+W, Ctrl+S, Ctrl+O and the like are not app shortcuts
    there (`terminalKeepsKey`: the app keeps shifted chords, F-keys and, on macOS, Cmd chords). Ctrl+Shift+C/V (Cmd+C/V on
    macOS; Ctrl+C with a selection on Windows) copy and paste. Links open with `shell.openExternal` (http, https, mailto only).
    New Terminal: palette `Argus Desktop: New Terminal`, Ctrl+Shift+`. `terminalKeepsKey` also gives Ctrl+` and Ctrl+P to the
    app (VS Code's commandsToSkipShell).
  - **The panel (PR7).** Terminals are still `PanelState` entries with `kind: "terminal"` in `state.panels` (so the host wire and
    `viewState` are unchanged; `tabGroups` does not list them) but `main.tsx` leaves them out of the tab strip and `TerminalPanel`
    (`shell/terminal.tsx`) draws them under `.content`: list, + / clear / kill / maximise / close buttons, a drag handle (window
    `mousemove`, keyboard Up/Down) and the xterm panes. Page state: `terminalOpen`, `terminalHeight`, `terminalMaximized`,
    `terminalActive` in `store.ts`. A terminal's `viewState.active` means "panel open and this one selected", so the extension's
    `activeTerminal` follows the panel; `terminal.open` with `active` (a `show()`) and `terminal.focus` open the panel.
    `removePanel` picks the next terminal and closes the panel when the last one goes. Open state and height go to main as
    `terminalPanel.state` and are kept in workspace state (`argus.desktop.terminalPanel`, sent back in `shell.init`); the shells
    are not restored. Actions `argus.desktop.toggleTerminal`, `killTerminal`, `clearTerminal` and `maximizeTerminal` are
    `shellActions` (keybinding, View and Terminal menus in `main/index.ts`, palette entries in `package.desktop.json` that the host
    forwards). Decision: the editor-tab terminal is removed (no "Move Terminal into Editor Area"), the panel is the only place.
  - **node-pty.** `@lydell/node-pty` (MIT), a fork of microsoft/node-pty that ships prebuilt N-API binaries for win32, darwin and
    linux (x64 and arm64) as per-platform optional packages, so a fresh `npm ci` needs no Visual Studio Build Tools, Python or
    `electron-rebuild` and the binary loads in any Electron. It is an `external` of the main bundle (`scripts/build-desktop.mjs`)
    and loaded with `require` the first time a terminal opens, so `npm test` never loads it. PR5's packaging has to unpack it from
    the asar (`asarUnpack` for `node_modules/@lydell/node-pty*`). On Windows `pty.pid` is 0 until ConPTY has started the shell;
    `processId` waits for it (3 s at most). It is a beta tag on npm (`1.2.0-beta.18`, the only published line); pinned by the lock file.
  - Licences for the PR5 About box: xterm.js (`@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`) MIT; `@lydell/node-pty` MIT
    (includes microsoft/node-pty, MIT, and the ConPTY/winpty pieces it ships, see its LICENSE).
  - `test/desktop/terminal.mjs` runs only `echo`, `exit` and a waiting `node` in the sandbox's temp HOME, and checks the pids are gone.
- **Isolation of runs.** Everything that reaches outside the app's own folders is tied to `HOME`/`USERPROFILE`/`APPDATA`
  (settings import, the extension's `~/.claude`) or to the user data folder, so tests set those to a temp folder.

**Running it.** `npm run compile` once (the extension itself), then `npm run desktop` (rebuilds `out/desktop/` and opens
the window; `npm run desktop -- --folder <path>` for a folder). To try it without touching your real Argus data or the
daemon your VS Code windows use, give it a throwaway home and its own daemon socket and user data folder:

- `HOME` and `USERPROFILE`: a temp folder, so `~/.claude` is not read or written (sessions, hooks, host marker, daemon copy).
- `ARGUS_CHAT_SOCKET`: a private pipe (`\\.\pipe\argus-try` on Windows) or socket path, so it never meets the real chat daemon.
- `ARGUS_DESKTOP_USER_DATA`: a temp folder for Electron's user data (state, settings, logs).
- `ARGUS_DESKTOP_DEVTOOLS=1` opens DevTools for the window.

Stop the daemon the app starts on a private socket when you are done; it outlives the window by design.

**Smoke test.** `npm run test:desktop` (not part of `npm test`; needs the Electron binary and a display, and `npm run compile`
first) drives the real app with Playwright's `_electron`. It builds a temp home with three fixture sessions (written by
the real session hook), a private `ARGUS_CHAT_SOCKET` and a temp user data folder, then checks that the board lists the
sessions (board and sidebar tree), the Settings and Plugins tabs switch, the status bar shows "N need you", clicking it opens a quick pick whose
choice opens a chat that renders its composer, the palette shortcut works with that frame focused and runs a command, an inline tree
button asks with an input box and renames a session, Ctrl/Cmd+W closes the active tab but not Logs, the daemon was started by
`desktopDaemonLaunch`, and there are no console or page errors. It gives up after 100s (`SMOKE_DEADLINE_MS`) so cleanup always runs, and sets `argus.chat.backgroundIdleMinutes` to 0 so a missed daemon exits by itself. It stops that daemon and removes the temp folders at the
end. `SMOKE_KEEP=1` keeps the temp folder, `SMOKE_DEBUG=1` prints tabs, toasts and the Logs tab after opening the chat.
`npm run test:desktop:commands` runs every command in `package.json` from the palette and fails on a "not available" or
"command not found" toast (it leaves out sign-in, the Claude installer and the OS file manager). Both tests share
`test/desktop/harness.mjs`, which gives the app a temp HOME/USERPROFILE/APPDATA, a private daemon socket and user data folder,
and stops the daemon afterwards.

On macOS a local run stays in the background, so you can keep working: the harness loads `test/desktop/background.cjs` into
Electron before the app, which makes the windows transparent, lets clicks through them, never activates them, hides the Dock
icon and gives the app a stand-in clipboard. To watch a run, turn it off: `ARGUS_TEST_BACKGROUND=0 npm run test:desktop`. The
Dock icon can still flash as the app starts, and the app's menu bar icon shows during a run. CI (`CI` is set), Windows, Linux
and `test:desktop:packaged` always run with normal windows. A test that starts Electron itself must pass the harness's
`background` arguments too, as `windows.mjs` does.

`npm run test:desktop` also runs `test/desktop/restore.mjs` (also `npm run test:desktop:restore`): three chat tabs, quit, start
again on the same user data folder; the layout file has every tab with its state, the tabs come back, only the shown tab (the
Control Center) is restored (read from the "restoring" log lines) and clicking a chat restores only that chat. The smoke test
also covers the Settings tab's desktop section, the tray count, the webview right-click menu (context merged, command run,
clipboard put back afterwards), close to tray, and recovery from `forcefullyCrashRenderer()`. Unit tests: `test/desktopLayout.test.ts`.

`npm run test:desktop` also runs `test/desktop/folders.mjs` (`test:desktop:folders`: an empty window opens on the start screen with the
recent list, a plain click reuses it and Ctrl/Cmd-click opens a new window, the sidebar header and folder menu, the same folder
focuses its window, the This Window / New Window question and `argus.desktop.openFolderIn`, Close Folder, Welcome from the palette,
Help and File menu items, removing and clearing recent entries; native dialogs are stubbed). Unit tests: `test/desktopFolders.test.ts`.

`npm run test:desktop` also runs `test/desktop/workspaces.mjs` (`test:desktop:workspaces`: Add Folder turns a one-folder window with a
file tab into an untitled workspace in the same window with the tab kept, the layout and state carried to the workspace key
and the board showing both folders' sessions; closing an unsaved workspace asks; Save Workspace As writes the file with
relative paths; edits to the file from outside, Remove Folder, Close Workspace, reopening from the recent list with its tabs,
Open Workspace from File, and the same file never opening in two windows; dialogs are stubbed). Unit tests:
`test/desktopWorkspaces.test.ts` (parsing, key, settings scopes, shim folders, board scope).

`npm run test:desktop` also runs `test/desktop/windows.mjs` (`test:desktop:windows`: a second window opened from the palette's
Open Recent shows only its folder's sessions, the same folder focuses its window, a settings toggle in one window shows in the
other, a second launch of the app opens its folder in the running process, links route by folder, closing one window keeps
the other and saves its bounds) and `test/desktop/import.mjs` (`test:desktop:import`: the first-run settings import, with
VS Code's settings file under the temp APPDATA) and `test/desktop/editor.mjs` (`test:desktop:editor`: Open File from the palette
with the native dialogs replaced in main, typing, Ctrl+S, the dirty-close prompt (Cancel / Don't Save / Save), reopening focusing
the tab, a change on disk reloading a clean tab, `openSettingsJson` in the editor, and the tabs after a restart; it reads the
events an extension is told from the `ARGUS_DESKTOP_EVENT_PROBE` log lines) and `test/desktop/terminal.mjs` (`test:desktop:terminal`:
Ctrl+` opens the panel with a shell, `echo` output read from the page, the events an extension is told, hide and show with Ctrl+`
and the status bar button, Ctrl+P inside a terminal, the + button and the list, dragging the height, maximise, New Terminal from
the palette (a terminal the extension creates) showing in the panel, kill and quitting end the shell and a `node` under it, a failed
exit keeps its entry, Ctrl+W stays with the shell, the panel's open state and height after a restart). The six scripts take about 100 s together (the three plugin scripts add about 30 s). The harness gives tests a second
folder (`work2`); Playwright's `launch` cannot start a second app process on the same user data folder (the lock), so the
second launch is spawned directly. Unit tests: `test/desktopWindows.test.ts` (URI rewrite and routing, PATH parser, fan-out,
recent folders and bounds, settings import, log cap, command line); `test/desktopEditor.test.ts` (TextDocument positions, offsets,
CRLF and change events; findFiles on both paths; dialog mapping; atomic write; editor tabs in the layout; the editor shim against a
fake page); `test/desktopTerminal.test.ts` (shell, args, env and folder choice, scrollback, key handling, `TerminalManager` against a
fake pty, the terminal shim against a fake host; none of it loads node-pty).


**Plugin milestone tests.** `npm run test:desktop:plugins` (also part of `npm run test:desktop`) runs the three plugins
unchanged in the real app: `test/desktop/plugins-memory.mjs`, `plugins-docker.mjs` and `plugins-timekeeper.mjs`, sharing
`test/desktop/pluginKit.mjs`. The rules they follow, and any new plugin test must too:

- The plugins are read-only sources. `plugins/memory` is built (with the repo's TypeScript, into the sandbox) and the other two are
  *copied* (their built `out/`, manifest and `media/`) into the sandbox's `~/.claude/argus/plugins/<name>`, pre-trusted through
  the sandbox's `globalState.json`. Nothing is built, installed or written in `hub/apps/argus-timekeeper` or
  `~/.claude/argus/plugins/docker-wsl`. Their folders can be overridden with `ARGUS_TEST_TIMEKEEPER` / `ARGUS_TEST_DOCKER_WSL`.
  Each script first runs `check-desktop-api.mjs --plugin <source>` and fails when the shim doesn't cover the plugin.
- A script prints `SKIP <plugin> ...: <reason>` and exits 0 when its prerequisite is missing (plugin not found or not built; for
  docker-wsl: not Windows, no `wsl.exe`, Docker unreachable in the distro `Ubuntu`, or neither `node:24` nor `alpine` already present, as
  the test never pulls images).
- **timekeeper** talks only to a fake Hub the script starts on `127.0.0.1:<random port>` (`startFakeHub`); the plugin's `hubUrl`
  is set in the sandbox's `argus.plugins.config`. The token is stored through the app's own secret store in the sandbox's userData
  (Electron `safeStorage`), never the real Windows Credential Manager or VS Code secrets. It checks the status bar item, the menu
  and its commands, that typing in an editor tab is counted as editing (the entry's guessed kind is hands-on; reading alone says
  reviewing), the token stored encrypted under the plugin's key, the session chip on the board card and the Time section in the
  chat's Details pane. Keep `minSegmentSeconds: 0` or entries wait a minute to be flushed.
- **docker-wsl** lists every container of the distro (`docker ps -a`, read only), but the script only acts on one throwaway container
  it creates (`argus-desktop-test-<random>`, `--rm`, ends by itself after 3 minutes) and removes it by name in a `finally`. Other
  projects' containers (e.g. pgvector databases) are never started, stopped, exec'd into or removed.
- **memory** edits a fixture memory under the sandbox's `~/.claude/projects`, through the tab's Edit button, the editor and Ctrl+S.
- Not covered here, left for a manual check with the real home, login and Hub: timekeeper recording to the real Hub from the
  desktop app, the Docker tab against real containers, a real Claude session typing in a terminal.

**Adding a shim member.** `npm run compile` runs `scripts/check-desktop-api.mjs`, which lists every `@types/vscode`
symbol used in `src/`, `chat/host/` and `plugins/*/src` (including members of returned objects such as
`webview.options`) and fails when one is missing from `implemented.json`. Implement it in the right file of
`desktop/shim/`, add its fully qualified name (`window.createWebviewPanel`, `QuickPick.busy`) to `implemented` (or
`stubbed` for a placeholder), and add a test when it holds logic. `node scripts/check-desktop-api.mjs --plugin <dir>`
checks an outside plugin's TypeScript sources the same way. The files under `desktop/shim/` and `desktop/exthost/`
use erasable TypeScript only (no `enum`, `namespace` or constructor parameter properties) because tests run them
with node's type stripping.

### Packaging Argus Desktop

`npm run desktop:dist` builds the installers for this machine's OS into `dist/`; `npm run desktop:dist:dir` builds only the unpacked
app (`dist/win-unpacked`, `linux-unpacked`, `mac*/`). Both run `scripts/desktop-dist.mjs`, which compiles, writes
`out/desktop/THIRD_PARTY_NOTICES.txt` (`npm run desktop:notices`), checks that node-pty's prebuilt files for this OS and CPU are
installed and runs electron-builder with `desktop/electron-builder.yml` and `--publish never`. `--no-compile` skips the compile
when it already ran. `productName` and `appId` are defined only in that file (placeholders until David confirms them; the
`appId` cannot change after a public release without breaking updates).

- **What is packed**: `out/`, `package.json` (its `main` becomes `out/desktop/main.js` through `extraMetadata`), `media/`, `hooks/`,
  `skills/`, `api/*.d.ts`, `CHANGELOG.md`, `desktop/package.desktop.json` and node-pty. Not packed: `src/`, `test/`, `chat/`,
  `scripts/`, `plugins/`, the `desktop/` TypeScript sources and source maps. esbuild bundles nearly every dependency into `out/`;
  only `@lydell/node-pty` and its platform package stay real files, because the operating system loads their `.node`,
  `.dll` and `OpenConsole.exe`. The .vsix is unchanged (`.vscodeignore` excludes `desktop/`, `out/desktop/` and `dist/`; compare
  `npx vsce ls --no-dependencies` with main).
- **asarUnpack**: `hooks/`, `skills/`, `out/chat/daemon.js` and node-pty, because Node and the OS read them from disk, not through
  Electron's asar layer. The icon is `desktop/build/icon.png` (rendered from `media/logo.svg` by `npm run desktop:icon`, checked
  in); electron-builder makes the .ico and .icns from it.
- **Targets**: Windows NSIS (per user, no admin), macOS dmg and zip (the updater needs the zip), Linux AppImage and deb. node-pty
  ships one platform package per OS and CPU and only this machine's is installed, so each target is built on its own runner:
  Windows x64, Linux x64, macOS arm64 and macOS x64 (not universal, for that reason). electron-builder writes one `latest-mac.yml` per
  build, so the release workflow merges the two (`scripts/merge-update-manifests.mjs`).
- **Fuses** (`electronFuses` in the yml): RunAsNode stays on, because the chat daemon falls back to the app's binary with
  `ELECTRON_RUN_AS_NODE` when there is no system Node 24. NodeOptions and `--inspect` stay on because Playwright connects to the
  packaged app through the inspector in `test:desktop:packaged`. Cookie encryption, embedded asar integrity validation and
  OnlyLoadAppFromAsar are on (checked on Windows; integrity is not enforced on Linux, unverified on macOS until CI has built it).
  `grantFileProtocolExtraPrivileges` is off: the app serves its pages from its own protocols.
- **Signing** reads only the environment, and a build with none of it is unsigned and says `[signing] ... UNSIGNED` in its log; it
  never fails for a missing secret (the script drops empty variables, which is what a missing GitHub secret becomes).
  Windows: `AZURE_TRUSTED_SIGNING_ENDPOINT`, `_ACCOUNT`, `_PROFILE`, `_PUBLISHER` (the certificate subject; electron-builder's schema requires it, so without it the build stays unsigned) plus the Azure client variables (`AZURE_TENANT_ID`,
  `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`), or a certificate in `WIN_CSC_LINK` with `WIN_CSC_KEY_PASSWORD` (`CSC_LINK` is the Mac certificate: the script drops it on Windows, and the workflow passes it to the macOS runners only). macOS: `CSC_LINK`
  (or `CSC_NAME`) and `CSC_KEY_PASSWORD` for the Developer ID Application certificate, and notarisation with `APPLE_API_KEY` (the .p8 file's path, or its text as a CI secret: the script writes the text to a temp file),
  `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. Hardened runtime and
  `desktop/build/entitlements.mac.plist` are already set. In the publish workflow the secrets are `AZURE_TRUSTED_SIGNING_*` (including `_PUBLISHER`),
  `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `MAC_CSC_LINK`,
  `MAC_CSC_KEY_PASSWORD` and the `APPLE_*` ones; none exists yet, and they are to be created through `infra/github`.
- **Unsigned macOS** builds are signed ad hoc (`-c.mac.identity=-`): the fuses are flipped inside the Electron binary, and an arm64 app
  whose signature no longer matches does not launch. Ad hoc is still not Developer ID, so Gatekeeper warns and auto-update falls back
  to the release page. Unverified until CI builds it on macOS: open the arm64 build from a `dry_run` of publish.yml.
- **Product name**: `productName` in `desktop/electron-builder.yml` is the one definition; the window titles, tray tooltip, update messages
  and About take it from there. Still literal "Argus Desktop": the extension host label (`desktop/exthost/host.ts`), the log channel name
  and the secret-store error text. Change those with a rename.
- **Third-party notices**: `THIRD_PARTY_NOTICES.txt` is generated from the packages in the bundles' source maps, and Help > About
  credits (`desktop/shared/credits.ts`) are checked against each package's `license` field by `test/desktopRelease.test.ts`.
  Codicons (CC-BY-4.0) must stay credited. The script exits 1 (failing `desktop:dist` and `npm test`) when a bundled name has neither a
  `package.json` in `node_modules` nor a licence header in the maps' `sourcesContent`. It reads every `.map` under `out/`, so a stale map
  from an older build can cause this: delete `out/` and compile again. Otherwise install the package, or add its licence header.
- **Packaged smoke test**: `npm run test:desktop:packaged` (not part of `test:desktop`; run `desktop:dist:dir` first) starts the
  unpacked app from `dist/` under a temp HOME, USERPROFILE, APPDATA and LOCALAPPDATA, with `ARGUS_DESKTOP_NO_OS_INTEGRATION=1`, a
  private `ARGUS_CHAT_SOCKET` and a temp user data folder. It checks the board, a chat tab whose daemon starts from the unpacked
  `daemon.js`, hooks and skills on disk, a terminal (node-pty loads from the package) and a clean exit. Never run an installer
  or a packaged build outside this script.

### Releasing

`.github/workflows/publish.yml` releases the extension and the desktop app together from `main`. The `publish` job checks the
version, runs `npm test`, packages the .vsix, publishes to the Marketplace, tags `vX.Y.Z` and creates a **draft** release with the
.vsix. The `desktop` jobs (one per OS and CPU) check out the same commit, run `npm test` and `npm run desktop:dist`, and upload the
installers, `latest.yml` / `latest-linux.yml` and the blockmaps to the draft with `gh release upload`; macOS manifests wait as
artifacts. The `finish` job merges them into `latest-mac.yml`, uploads it and publishes the draft, because the updater only sees
published releases. `dry_run` builds the .vsix and all installers and keeps them as workflow artifacts, with no tag, release or
Marketplace publish. If a desktop job fails after the Marketplace publish, re-run the failed jobs: uploads use `--clobber`, and the
release stays a draft until `finish` passes. `ci.yml` runs `npm run test:desktop` (under `xvfb-run` on Linux) and an unpacked build on
every pull request, then the packaged smoke test on all three (Linux under xvfb-run; on macOS the --dir build is ad-hoc signed, and a failure there means the Mac app no longer launches). The test scripts run on a CI runner because the harness stands in a fake `claude` (a path in `argus.chat.claudePath`) when none is installed, asks for the dark theme where a check needs it, and passes `--no-sandbox` to a plain Linux launch. Both workflows were checked with actionlint but can only be run on GitHub.

### Auto-update

Code: `desktop/main/update/` (`policy.ts` pure decisions, `daemonStatus.ts` the daemon query, `controller.ts` the flow
with everything injected) and `startUpdates` in `desktop/main/index.ts`, which wires in `electron-updater` (a
devDependency, bundled into `out/desktop/main.js` by esbuild like the other packages). Releases come from the GitHub
Releases of `Import-Star/argus` (`publish:` in `desktop/electron-builder.yml`; electron-builder writes `app-update.yml`
and `latest*.yml` from it).

**When it runs.** Only when `osIntegrationAllowed(app.isPackaged)`: an installed app without
`ARGUS_DESKTOP_NO_OS_INTEGRATION=1`. A first check comes 60 s after start (`ARGUS_DESKTOP_UPDATE_DELAY_MS` changes it, for
tests), then every 4 hours, only while `argus.desktop.updates.auto` (default true, `desktop/package.desktop.json`) is
on; it is re-read before every check. Help > Check for Updates always looks, whatever the setting.

**Flow.** `update-available` with a newer semver (`compareVersions` from `src/chat/buildOrder.ts`) starts the background
download (`autoDownload`; `autoInstallOnAppQuit` is off so nothing installs behind the user's back). When it finishes a
toast in the front window says "Argus Desktop X.Y.Z is ready - Restart to update" (Restart to update / Later), and
"Restart to Update (X.Y.Z)" appears in the Help menu (the app menu on macOS) and the tray menu. Restart to update asks the chat
daemon which chats are busy (`queryDaemonStatus`) and decides with `installPlan`:

| Daemon                                              | What happens                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------- |
| not running (no info file, nothing listening)       | install                                                                   |
| running, no chat busy, on system Node               | install                                                                   |
| running on the app's own binary, chats open         | ask: Install now / Cancel (installing stops the daemon and its chats)     |
| running on the app's own binary, no chats (hello.sessions empty) | install                                      |
| running on the app's own binary, chat count unknown | ask: Install now / Cancel                                                 |
| running, chats busy                                 | ask: Install when chats are idle (polls every 10 s, then installs) / Install now / Cancel |
| running but older (no `busy` request) or no answer  | ask: Install now / Cancel (it cannot say when it would be idle)           |

"Busy" is the daemon's own rule, `!session.stoppable`: a turn is running or background tasks are. When the daemon runs on the
app's own binary (the fallback in `desktop/exthost/daemonLaunch.ts` when no system Node 24 exists; the daemon's info file
says `electron: true`) the question adds that installing stops the daemon and the chats it holds. Normally the daemon
runs on system Node from `~/.claude/argus/daemon/<sha>.js`, not from the app, so the installer can replace the app while VS
Code windows keep using it, and the new app version starts or reuses that daemon by the usual build order.
Restart to update first runs `prepareQuit` (`desktop/main/index.ts`): each window's unsaved-tab prompt (Cancel installs nothing and Restart to update stays usable), then the windows shut down, then `quitAndInstall`. On Windows `quitAndInstall` spawns the installer before `app.quit()` and the installer kills the app about 1.3 s later, so the normal before-quit prompt would be too late. If the install then fails without quitting (on Linux a cancelled pkexec prompt, a wrong password or a held dpkg lock makes the updater emit `error`), the `installFailed` hook relaunches the app, because its windows are already shut down.

**The daemon request.** `{ op: "busy" }` in `src/chat/daemonProtocol.ts` returns the busy session ids. `DAEMON_PROTOCOL` stays 2: it
is a new op, not a changed frame, so older clients and daemons keep working. The updater's hello sends `builtAt: 0` and no
`version`, so it is never newer than a running daemon and cannot cause a hand-over. An older daemon answers `Unknown op busy`,
which the updater treats as "can't tell". The info file (`chat-daemon.json`) also gained `executable` and `electron`.

**What the user sees without signing.** Windows: an unsigned NSIS update installs; the installer is unsigned so SmartScreen
may warn, and with no `publisherName` set nothing verifies the publisher. macOS: Squirrel.Mac only installs into a Developer
ID signed app, so when `codesign -dvv` shows no Developer ID authority (unsigned or ad-hoc) the app does not download. It
shows "A new version of Argus Desktop is available: X.Y.Z" with "Open the release page", and a "Version X.Y.Z Available..."
menu item, which opens `releases/tag/vX.Y.Z`. Linux: an AppImage replaces itself; a deb goes through electron-updater's DebUpdater, which asks for administrator rights (neither is tested here).

**Testing without GitHub.**
- `npm test` -> `test/desktopUpdate.test.ts`: version checks, the install decision, `codesign` parsing, the unsigned-macOS
  fallback, the controller with a fake updater and UI (busy / idle / old daemon / cancel / wait-until-idle), and
  `queryDaemonStatus` against a fake daemon and the built one.
- `npm run test:desktop:updater` (also part of `test:desktop`; Windows only, it skips elsewhere): starts the real app (not
  packaged) with `ARGUS_DESKTOP_UPDATE_URL=http://127.0.0.1:<random port>/` pointed at a local server that serves a
  generic-provider `latest.yml` and a fake `Argus-Desktop-Setup-99.0.0.exe`, waits for the toast, checks the menu, clicks
  Restart to update and checks that the install was recorded. `ARGUS_DESKTOP_UPDATE_DRY_INSTALL=1` records
  `quitAndInstall` instead of running it. Both variables work only in an unpackaged run (`feedOverride` and
  `dryInstall` return nothing when `app.isPackaged`), so an installed app can never be pointed at another server. The feed override works with `ARGUS_DESKTOP_NO_OS_INTEGRATION=1` too, so an unpackaged run with it checks and downloads from the test feed; always pair it with `ARGUS_DESKTOP_UPDATE_DRY_INSTALL=1`, or Restart to update runs the downloaded installer. The run
  writes a `dev-app-update.yml` under the temp userData folder for electron-updater, which otherwise looks for one next to
  the app. The hooks `__argusDesktopUpdate`, `__argusDesktopUpdateCheck` and `__argusDesktopUpdateRestart` are for tests.

Not covered here (manual, needs a real GitHub pre-release and an installed build): the NSIS update with a chat open, the Linux
AppImage update and the macOS paths on a real Mac.

## Architecture

```
src/extension.ts                 activation, command registration, wiring
src/api.ts                       builds the ArgusApi object handed to plugins
src/types.ts                     shared types (session records, cards, PR summaries)
api/index.d.ts                   the same API, as the public .d.ts contract
api/webview.d.ts                 the webview-side contract for a tab
src/providers/
  SessionTreeProvider.ts          sidebar tree of sessions
  AttentionStatusBar.ts           "N need you" status bar item
  ControlCenter.ts                Control Center webview panel: hosts every registered tab
  WelcomePanel.ts                 Welcome page: session tracking status and setup, how plugins work
  SessionsTab.ts                  the core's own tab (Sessions, larger), built on registerTab
  WhatsNewPanel.ts                What's New page shown after an update
  AttentionNotifier.ts            notifications when a session needs you or finishes
  SettingsTab.ts                  the Settings tab: package.json settings in, user-level edits out
  PluginsTab.ts                   the Plugins tab: marketplace and installed plugins, install/update/uninstall
  ProjectsTab.ts                  the Projects tab: a list of projects with thread counts by state; `act` runs a `ProjectAction` for the tab and for a conversation's Settings tab; also registers the project label chip on board cards and feeds the project conversation's Overview pane (`overviewFor`, re-pushed on its `onDidChangeOverview` when sessions, project files, instructions or notes change; `setThreadArchived` and `openSettings` back its resolve and Project settings buttons); `projectOf` gives the Sessions tab each card's project for group by project
  UsageStatusBar.ts               Claude plan usage status bar item
src/services/
  SessionStore.ts                 merges hook records + Claude Code's session registry into cards and columns; `cardsFor(ids)` builds cards outside the window scope, which the Projects tab needs
  TranscriptIndex.ts              reads transcripts incrementally for per-card token use and transcript search
  backgroundAgents.ts             a session's background sub-agents from Claude Code's subagents/agent-<id>.meta.json files (running, finished or stopped, worktree and branch), for card timers and the chat's Details pane
  HookInstaller.ts                edits ~/.claude/settings.json, copies the hook script
  GhPrSyncService.ts              PR state through the gh CLI, exposed to plugins as api.prs; also finds the PR of a branch; `fetchActivity` gets recent comments and merge state for argus.chat.prActivity
  PrActivityWatcher.ts            after a PR sync, fetches comments of Argus chats' open PRs whose updatedAt or mergeable moved and hands them to the daemon's `prActivity` op
  prActivity.ts                   no vscode import: which comments and conflicts are new (`newActivity`) and the message sent to the chat; the daemon keeps what was sent in ~/.claude/argus/pr-activity.json
  openSession.ts                  opens sessions in Argus chat
  archiveSession.ts               archive (one session or a batch) plus plugin-supplied cleanup (registerArchiveCleanup)
  chatDetails.ts                  plugin sections for the chat Details pane (registerChatDetails)
  chatExtensions.ts               plugin scripts that run in the chat webview (registerChatExtension)
  search.ts                       Argus search over chats and plugin items (registerSearchSource)
  argusProjects.ts                projects on disk (~/.claude/argus/projects): project.json, instructions, notes, threads; no vscode import; `threadSetup` resolves a thread's model, effort and permission mode (thread, then project, then Claude Code); `paused` is checked by the daemon tools, `reportBack` and `ChatManager.openInProject`; tested modules import siblings with a `.ts` extension
  claudeSettings.ts               model, effort, permission mode and Remote Control read from Claude Code's settings files; shared by the host and the daemon
  threadWorktree.ts               `createThreadWorktree` (git worktree add through `execFile`, for `start_thread` when a project's `worktrees` is on) and `worktreeSlug`; no vscode import
  projectOverview.ts              `threadGroups` (the rows the Overview pane draws and the Projects tab counts) and `buildOverview` (goal, folders, instructions length, notes, settings, the other projects); no vscode import
  projectThreads.ts               thread state groups for the Projects tab (`threadGroup` shows a thread idle over a week as Resolved, computed at render), the in-memory session-to-project index and `moveIntoProject` (makes existing chats threads); no vscode import
  importChats.ts                  builds session records from existing Claude Code transcripts (Import Existing Claude Chats)
  PrLinkParser.ts                 PR URL parsing, exposed as api.prs.parse
  UsageService.ts                 Claude plan usage, reads from Anthropic's OAuth endpoint
  settingsSchema.ts               turns package.json contributes.configuration plus current values into Settings tab groups
  PluginHost.ts                   finds, loads and reloads plugin folders; owns their lifetime
  marketplace.ts                  reads the marketplace file; installs, updates and removes plugin folders
  PluginConfig.ts                 a plugin's slice of argus.plugins.config
hooks/session-tracker.ts         runs inside Claude Code hooks, writes session JSON
media/host.js, styles.css        Control Center webview shell: tab switching, shared CSS classes, timers
media/sessions.js                the Sessions tab: board, search, keyboard shortcuts, multi-select
media/settings.js, settings.css  the Settings tab
media/projects.js, projects.css  the Projects tab
media/welcome.js                 Welcome page buttons
media/search.js, search.css      the search overlay, loaded by the Control Center and bundled into the chat webview
chat/host/ChatSession.ts         window-side stand-in for a chat: forwards its calls to the daemon
chat/host/daemonClient.ts        the window's connection to the daemon: spawn, hello, reconnect
chat/daemon/AgentSession.ts      the session that runs the Agent SDK query
chat/daemon/projects.ts          the project conversation's thread tools: start_thread, list_threads, message_thread; the daemon opens threads itself, with no window; `shouldReport` is the rule for when a thread's turn reports to the conversation (`reportBack` in `server.ts` sends it); the session's `reportTurn` is set when the conversation's message starts its turn and kept until a report is sent, so a message you type never cancels it; `reportBack` runs on the `meta` event before the idle and restart checks, on a result and when a thread is stopped (`closeSession`), not when background tasks change (the CLI starts a notification turn that ends the work), and also reports an error; `openTurns` holds a report back while an interrupted turn's result is still due; `reportMessage` sets `fromMode` from the thread, never the conversation, and withholds the text from a bypass conversation; `withholdsText` is that rule, also used for PR comment text; `threadPromptsFor` picks the prompts a conversation's threads wait on, which `server.ts` sends to the conversation as a `threadPrompts` message whenever a thread's prompt opens or closes, and in its `open` result; the window answers one with a `respond` call on the thread itself, so the conversation's agent has no way to answer it: none of its tools does, and `message_thread` queues its message until the user answers
chat/daemon/server.ts            socket server, idle rule, restart when idle; `prActivity` sends a chat what is new on its PR, once across windows
chat/daemon/main.ts              daemon entry point
chat/webview/                    the chat UI (Preact), bundled by scripts/build-chat.mjs
chat/webview/index.tsx           the VS Code entry: acquireVsCodeApi, theme-vscode.css, search, plugin extensions, Mermaid
chat/webview/mount.tsx           mountChat(root, { host, features }): the entry the chat UI package exports
chat/webview/features.ts         what the host can back (rewind, shell, review...); Argus turns everything on
chat/webview/theme-vscode.css    the chat's colour and font variables, taken from the VS Code theme
chat-ui/                         the chat UI package for web apps: package.json, theme-plain.css, README; built to chat-ui/dist
src/chat/                        chat pieces the window uses: local slash commands, sign-in (claudeLogin.ts), panels
src/diffReview/                  diff review
src/services/claudeSetup.ts      finds, installs and updates Claude Code
src/chat/daemonProtocol.ts       message format between a window and the daemon
src/chat/protocol.ts             also holds `EFFORT_LEVELS` and `PERMISSION_MODE_CHOICES`, the lists the chat pickers and the Overview pane's Settings tab share
chat/webview/components/OverviewPane.tsx  the project conversation's side pane (Threads, Context, Settings, Details tabs) from the `overview` host message, which only a project conversation gets; it stays out of the daemon protocol
chat/webview/components/ThreadPane.tsx  a project thread shown beside its conversation: the second session id of a `single` layout, set by `ChatManager.showBeside`
src/chat/projectPrompt.ts        the text appended to the system prompt of a chat that belongs to a project
```

Data flow: Claude Code fires a hook, `session-tracker` writes `~/.claude/argus/sessions/<id>.json`,
`SessionStore` watches that directory and Claude Code's own registry, builds `SessionCard`s, and the tree, status
bar and Sessions tab all subscribe to its `onDidChange`. The Control Center webview talks to the extension with
`postMessage`; `ControlCenter.ts` routes each message to the tab it names.

## Writing a plugin

A plugin is a folder in `~/.claude/argus/plugins` with an `argus-plugin.json` in it. Argus finds it on startup,
loads it into its own process and calls `activate()`. There is nothing to package and nothing to install into
VS Code, and **Argus: Reload Plugins** picks up a rebuild without reloading the window.

Loading a plugin runs its code with the same access Argus has to this machine, so Argus asks once per folder
before it loads one for the first time. **Argus: Reset Plugin Trust** makes it ask again.

### Layout

```
my-plugin/
  argus-plugin.json      the manifest Argus reads
  package.json           a plain npm package: typescript and @types, no VS Code fields
  tsconfig.json
  src/extension.ts       exports activate(argus, context)
  out/extension.js       what "main" points at, built by npm run build
  media/my-plugin.js     the tab's webview script
  media/my-plugin.css    the tab's stylesheet (optional)
  types/argus.d.ts       a copy of the API types
```

`~/.claude/argus/plugins/argus.d.ts` and `argus-webview.d.ts` are written there by the core every time it
starts, so they always match the Argus you are running. Copy them into your plugin and refresh them with a
script of your own:

```json
"sync:types": "cp ~/.claude/argus/plugins/argus.d.ts types/argus.d.ts && cp ~/.claude/argus/plugins/argus-webview.d.ts types/argus-webview.d.ts"
```

### The manifest

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "0.1.0",
  "apiVersion": 1,
  "main": "out/extension.js",
  "config": { "refreshSeconds": 30 },
  "commands": [{ "command": "argus.myPlugin.open", "title": "Argus: Open My Plugin" }]
}
```

- `id` is lowercase letters, digits and dashes, and must be unique across loaded plugins.
- `main` is relative to the folder and may not point outside it.
- `apiVersion` is the plugin API this needs. Argus skips a plugin that asks for more than it provides.
- `config` holds the default value of each setting. See [Settings](#settings).
- `commands` is what **Argus: Run Plugin Command** lists. Register each one yourself in `activate()`.

### The entry point

```ts
import * as vscode from "vscode";
import type { ArgusApi, ArgusPluginContext } from "../types/argus";

export function activate(argus: ArgusApi, context: ArgusPluginContext): void {
  const handle = argus.registerTab({
    id: "my-plugin",           // unique, lowercase [a-z0-9-]
    title: "Mine",
    order: 10,                  // lower sorts first; the core Sessions tab is 0
    script: vscode.Uri.joinPath(context.extensionUri, "media", "my-plugin.js"),
    style: vscode.Uri.joinPath(context.extensionUri, "media", "my-plugin.css"),
    onMessage(message) { /* handle a message the webview posted */ },
    onDidChangeVisibility(visible) { /* start/stop polling */ }
  });

  context.subscriptions.push(
    handle,
    vscode.commands.registerCommand("argus.myPlugin.open", () => argus.openControlCenter("my-plugin"))
  );
}

export function deactivate(): void {}  // optional
```

`import * as vscode from "vscode"` works in any file of the plugin, as it does in an extension. `deactivate()`
and everything pushed to `context.subscriptions` run when plugins are reloaded or VS Code shuts down.

`context` is an `ArgusPluginContext`, not a `vscode.ExtensionContext`: `pluginId`, `subscriptions`,
`extensionUri` and `extensionPath` (your folder), `globalStorageUri` (a folder of your own, already created),
`globalState`, `workspaceState`, `config` and `secrets` (VS Code's SecretStorage, scoped to your plugin; optional
in the types, so check it before use on older Argus versions).

`handle.post(message)` sends to your tab's webview script; `handle.setBadge(count)` sets the number on the tab.

### Settings

A plugin's settings live under one core-owned key, in normal VS Code settings, so a user can set them per user
or per workspace and Settings Sync carries them:

```json
"argus.plugins.config": {
  "my-plugin": { "refreshSeconds": 60 }
}
```

Read them through `context.config`, which falls back to the `config` block of your manifest:

```ts
const seconds = context.config.get("refreshSeconds", 30);
context.config.onDidChange((keys) => {
  if (keys.includes("refreshSeconds")) { restartTimer(); }
});
await context.config.update("refreshSeconds", 15);
```

The user and workspace scopes are merged key by key, so a workspace can override one key without restating the
rest. Document your keys in your plugin's README: they do not appear in the Settings UI.

### Optional extras

These work without a tab:

- `argus.registerSessionChips(card => chips)` adds a small label to session cards (e.g. a linked ticket). Called
  on every render, so keep it fast; call `.refresh()` on the returned handle when your data changes without a
  session change.
- `argus.registerArchiveCleanup(card => items)` offers extra steps when a session is archived (e.g. "remove work
  card"). Return `[]` when there is nothing to do for that card.
- `argus.registerChatDetails?.({ sections(card), onAction(sessionId, sectionId, itemId, value) })` adds sections to
  the Details pane beside an Argus chat. Sections are plain data (`row`, `note`, `select`, `button` items) that the
  chat draws itself, so no plugin code runs in the chat webview. A select change or a button press calls `onAction`;
  call `.refresh()` on the returned handle when your sections change without a session change. It's optional on
  `ArgusApi`, so call it with `?.` to keep working on older Argus versions.
- `argus.registerChatExtension?.({ id, script, style, media, onMessage(message, reply) })` runs your script inside
  every Argus chat webview, after the chat's own bundle. The script calls `argusChat.registerExtension(id, { mount,
  onMessage })`; `ctx.addReplyAction()` puts a button beside Copy under Claude's replies, and the reply it hands you
  carries the rendered element, the markdown, `setActive()` and an `overlay` for floating controls. `media: ["data:"]`
  (or `"blob:"`) lets the script play audio or video it builds. Registering or disposing reloads open chat tabs. Types
  are in `argus-webview.d.ts`; check for it with `?.` like `registerChatDetails`.
- `argus.registerSearchSource?.({ label, onOpen(item) })` makes your items findable in Argus search (Cmd+K / Ctrl+K in
  the Control Center or a chat). Call `.set(items)` on the returned handle with every item (`id`, `title`, optional
  `detail` and `text`) whenever your data changes; Argus does the matching. Picking a result calls `onOpen`, e.g. to
  open your tab on that item. Check for it with `?.`.

### Start a linked session

```ts
await argus.sessions.start({
  prompt: "Fix the login bug",
  link: { plugin: "my-plugin", id: card.id }, // sets record.links["my-plugin"] = card.id once the prompt is submitted
  model: "sonnet", // optional: model, effort and cwd override the chat's defaults for this session
  effort: "high",
  cwd: "/path/to/repo"
});
```

### Developing against a checkout

Point `argus.plugins.paths` at the folder instead of copying it into `~/.claude/argus/plugins`:

```json
"argus.plugins.paths": ["~/code/argus-my-plugin"]
```

Then the loop is: edit, `npm run build`, **Argus: Reload Plugins**.

If a plugin throws on the way up, Argus logs it to the **Argus Plugins** output channel and carries on loading
the others.

### Minimal webview-side tab

`ArgusTab.script` is loaded into the Control Center webview after the core's own host script, which defines
`window.argus`. Register with the same id you used in `registerTab`:

```js
window.argus.registerTab("kanban", {
  mount(root, ctx) {
    this.root = root;
    this.ctx = ctx;
    ctx.post({ type: "ready" }); // ask the extension for state — see the rule below
  },
  onMessage(message) {
    this.root.innerHTML = `<div class="row"><span class="title">${this.ctx.esc(message.title)}</span></div>`;
  }
});
```

Plain JS, no build step. The tab owns everything inside `root`, including its own toolbar and status line. The
CSP allows no inline scripts or event handlers: bind listeners in code, and escape every interpolated value with
`ctx.esc()`.

**CSS and class contract** (from `api/webview.d.ts`): the core stylesheet provides VS Code theme variables and
these classes, so use them instead of redefining them: `.mono`, `kbd`, `button`, `button.primary`, `button.icon`,
`button.link`, `.statusline` (`.n`, `.right`), `.row` (`.l1`, `.l2`, `.title`, `.t`, `.actions`, `.activity`),
`.glyph` (`.spin`, `.ok`, `.bad`, `.dot`), `.chips`, `.chip` (`.pr-open`, `.pr-merged`, `.pr-closed`),
`.empty-line`, `.sync-error`, `.muted`, `.badge`. Anything else goes in your own `style` stylesheet, scoped under
`[data-tab-root="<your-id>"]`. To follow the user's accessibility settings, check the `body` classes
VS Code sets: `vscode-high-contrast` (use `--vscode-contrastBorder`) and `vscode-reduce-motion` (no animations).
The core turns off animations itself under `vscode-reduce-motion`. An element with class `t` and
`data-since="<epoch ms>"` is re-rendered every second as elapsed time; add `data-precise="true"` for seconds.

**The rule**: `handle.post()` is dropped while the Control Center panel is closed, so a tab script must post
`{ type: "ready" }` on mount and the extension side must answer with full state — never assume your first `post`
from the extension arrives.

## Conventions

- The hook is not compiled: Node 24 runs `hooks/session-tracker.ts` directly, so use only erasable TypeScript
  syntax (no enums, namespaces or parameter properties). `tsc` type-checks it via `tsconfig.hooks.json`. It must
  stay dependency-free and fast. It runs on every Claude Code event, so never make it slow, and never let it
  throw or write to stdout (stdout of some hooks is shown to the agent).
- `api/*.d.ts` is the public plugin contract: changes must stay backwards compatible, or bump `version` and
  `API_VERSION` in `PluginHost.ts`. The core copies both files into `~/.claude/argus/plugins` on every start.
- Plugins must only use the API, never import core code.
- Every Control Center webview has a strict CSP: no inline scripts, no remote scripts. Escape all interpolated
  text with `ctx.esc()`.
- Webview accessibility (check new UI in the `*-hc` screens of `npm run snapshots`):
  - New CSS takes colours from variables, never a bare hex or `rgba()`: `--accent` for borders, `--accent-text` for
    text, `--accent-fill` with `--on-accent` for filled buttons, `--accent-soft` for tints, or `--vscode-*`.
  - A selected state needs a border or fill, not only `--accent-soft`: it is transparent in high contrast.
  - JS-driven motion (timers that swap glyphs, smooth scrolling) checks `body.vscode-reduce-motion`; CSS motion is
    already off under it. Don't use `prefers-reduced-motion`: it ignores VS Code's `workbench.reduceMotion`.
  - Don't set `outline: 0` without a visible `--accent` border on the element or its container.
  - New status bar items set `name` and `accessibilityInformation`. A state change the user should hear without
    looking goes in an `aria-live` region.
- Nothing may be specific to one company or repo. Use settings instead of constants.
- Never send or log the Claude OAuth token (relevant to `UsageService.ts`).
- Keep public behaviour in the relevant README and add a `changes/` entry (see
  `changes/README.md`) for the core or the plugin you changed.
  A plugin's settings only exist in its README, so a new key that is not written up is a key nobody will find.

## Publish your own build

Use this for your own fork or a private team build. Only the core is published; plugins are cloned, not
installed from the Marketplace.

1. Create a publisher at <https://marketplace.visualstudio.com/manage>.
2. In `package.json`, set `publisher` to yours, and update `repository`, `bugs` and `homepage`.
3. Bump `version` (in `package.json` and `package-lock.json`) and run `npm run changelog -- X.Y.Z` to move
   the `changes/` entries into `CHANGELOG.md`. Merge that to `main`; don't tag it.
4. Publish with Trusted Publishing, which needs no token. On your publisher's page choose Trusted Publishing, then
   Create, and enter your GitHub owner, repo, workflow file (`publish.yml`) and environment (`marketplace`). Create
   a `marketplace` environment in the repo settings (require a reviewer, allow only `main`). Then run
   **Publish to Marketplace and Open VSX** (`.github/workflows/publish.yml`) from `main`. It refuses a version that
   isn't higher than the last `v*` tag, publishes with `vsce publish --oidc`, then tags `vX.Y.Z` and creates a GitHub
   release with the `.vsix` attached. If you protect `v*` tags with a ruleset, let GitHub Actions bypass it so the
   workflow can create the tag. Tick `dry_run` to only build the `.vsix` and run the Open VSX checks in step 6.
5. To only build the `.vsix` locally, `npm run package:vsix`.
6. Open VSX (<https://open-vsx.org>) is where Cursor, Windsurf, VSCodium and other VS Code forks install extensions
   from. The same workflow publishes there in a second job, **Publish to Open VSX**, once the Marketplace has the
   version. One-time setup:
   1. Create an Eclipse account at <https://accounts.eclipse.org/user/register>. Fill in its _GitHub Username_ field
      with the GitHub account you will sign in to Open VSX with.
   2. Sign in at <https://open-vsx.org> with that GitHub account. On your profile page (avatar > _Settings_), click
      _Log in with Eclipse_, then _Show Publisher Agreement_, and agree to it.
   3. Under _Settings_ > _Access Tokens_ (<https://open-vsx.org/user-settings/tokens>), generate a token for this
      workflow. It is shown only once.
   4. Create the namespace named by `publisher` in `package.json`: `npx ovsx create-namespace <publisher> -p <token>`.
      That makes you a contributor, so you can publish, but Open VSX marks the extension as unverified (a warning
      icon on its page) until the namespace has an owner. To become the owner, open an issue at
      <https://github.com/EclipseFdn/open-vsx.org/issues/new/choose>.
   5. Create an `openvsx` environment in the repo settings that allows only `main` and has no reviewer (the job only
      runs after the `marketplace` job you approved), and add the token to it as the secret `OVSX_PAT`.
   6. Run the workflow with `dry_run` ticked. The **Publish to Open VSX** job then checks the token with
      `ovsx verify-pat` and publishes nothing.

   In each run, the **Publish to Open VSX** job downloads the `.vsix` the first job built, checks its SHA-256 matches,
   refuses a version that isn't higher than the latest one on Open VSX, checks the token, then runs `ovsx publish`
   (`ovsx` is a dev dependency, so `package-lock.json` pins its version). It runs even if the tag or GitHub release
   step failed, and it can't undo the Marketplace publish. If the Marketplace publish fails, it is skipped. If it
   fails itself, the run's annotations say "Open VSX not published": fix the cause, then use **Re-run failed jobs**,
   which runs it again with the same `.vsix`. To publish a `.vsix` by hand instead:
   `OVSX_PAT=<token> npx ovsx publish argus-control-center-X.Y.Z.vsix`.

Before publishing, check the packaged file list with `npx @vscode/vsce ls` — `api/*.d.ts` must be in it, because
the core copies those out for plugin authors — and run through the README's "Getting started" steps in a clean
VS Code profile (`code --profile-temp`) to confirm a first-time user can get sessions to appear.

## Code review

Claude reviews a pull request when the maintainer comments `/claude-review` on it
(`.github/workflows/claude-review.yml`, using `anthropics/claude-code-action`). It reads the diff with `gh`, checks it
against `CLAUDE.md` from the default branch, and comments on the PR. Only the GitHub user named in the
`CLAUDE_REVIEWER` repository variable can start it; anyone else's comment is ignored. To use it on a fork, install
the Claude GitHub App (<https://github.com/apps/claude>) on the repo, add a `CLAUDE_CODE_OAUTH_TOKEN` secret (from
`claude setup-token`) or switch the workflow to `ANTHROPIC_API_KEY`, and set `CLAUDE_REVIEWER` to your GitHub login.
