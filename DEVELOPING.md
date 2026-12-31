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
chat/daemon/projects.ts          the project conversation's thread tools: start_thread, list_threads, message_thread; the daemon opens threads itself, with no window; `shouldReport` is the rule for when a thread's turn reports to the conversation (`reportBack` in `server.ts` sends it); the session's `reportTurn` is set when the conversation's message starts its turn and kept until a report is sent, so a message you type never cancels it; `reportBack` runs on the `meta` event before the idle and restart checks, on a result and when a thread is stopped (`closeSession`), not when background tasks change (the CLI starts a notification turn that ends the work), and also reports an error; `openTurns` holds a report back while an interrupted turn's result is still due, and `heldTurnEnded` releases it if the CLI goes idle instead (a message answered inside the running turn); `reportMessage` sets `fromMode` from the thread, never the conversation, and withholds the text from a bypass conversation; `withholdsText` is that rule, also used for PR comment text; `threadPromptsFor` picks the prompts a conversation's threads wait on, which `server.ts` sends to the conversation as a `threadPrompts` message whenever a thread's prompt opens or closes, and in its `open` result; the window answers one with a `respond` call on the thread itself, so the conversation's agent has no way to answer it: none of its tools does, and `message_thread` queues its message until the user answers
chat/host/compaction.ts          a saved chat's messages with a divider at each compaction, and the ones from before it: `earlierMessages` gives the SDK the transcript up to the compaction, so it builds the older messages by its own rules; runs in the daemon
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
- `argus.registerSessionClaims?.(card => boolean)` claims sessions for your own view: the Sessions board (the
  Control Center tab and the sidebar) leaves out every card a provider returns `true` for, the way it leaves out a
  project's threads. Show them in your own tab instead. A claimed session still counts toward "needs you" (badges,
  status bar, notifications) and still shows in Argus search. Called on every render, so keep it fast (a `Set`
  lookup, not file reads); call `.refresh()` on the returned handle when your claims change without a session
  change. Check for it with `?.`.
- `argus.models?.list()` gives the models Argus chats offer in their model picker (`value`, `displayName`,
  `efforts`), for the signed-in account and less `argus.chat.hiddenModels`, so a plugin can offer the same choice and
  pass `value` to `sessions.start({ model })`. If no chat has reported it yet, the first `list()` returns `[]` and
  Argus asks a short-lived Claude process for it; `onDidChange` fires when it arrives or changes. Check for it with
  `?.`.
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
