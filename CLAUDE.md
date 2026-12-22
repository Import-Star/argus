# Argus (VS Code extension)

Core: the Claude Code Sessions board (sidebar, status bar, Control Center Sessions tab), Argus chat (a chat panel
running Claude Code through the Agent SDK), diff review, the Claude plan usage status bar item, and a plugin API.
Plugins are folders in `~/.claude/argus/plugins` that the core loads on startup. Official ones live in `plugins/<id>/`
and are listed in `plugins/marketplace.json`; each builds on its own and isn't part of the core package.
[DEVELOPING.md](DEVELOPING.md) has the architecture map, [README.md](README.md) the user-facing behaviour.

## Commands

- `npm run compile` builds everything: `tsc` for `src` to `out`, a type-check of the hook, and the esbuild chat
  bundles. `npm test` runs `test/*.test.ts` with `node --test`. Run both after every change.
- Before you finish a change to behaviour, search `README.md`, `DEVELOPING.md` and `docs/` for every name and phrase
  it touches: commands, settings, buttons, columns, what something does. Include what you removed, renamed or made
  default, not only what you added. The same fact is often in several places (the README, `docs/index.md`, a feature
  page and its title): fix every match, not just the first page.
- `npm run snapshots` renders the Sessions board, Settings and chat webviews from `test/fixtures/snapshots/*.json`
  to `out/snapshots/*.png` with Playwright. Run it after `npm run compile` and look at the PNG to check a UI change;
  add fields to a fixture to show new UI.
- `./install-local.sh` (or `.ps1`) builds and installs the extension over the user's copy; then reload the window.
- A plugin builds from its own folder with `npm run build`, then **Argus: Reload Plugins**.

## Layout

- `src/` — the extension host: `extension.ts` wires everything, `services/` holds the logic, `providers/` the views
  and status bar items, `diffReview/` diff review.
- `chat/host/` (Node) and `chat/webview/` (Preact) — Argus chat, bundled by `scripts/build-chat.mjs`. The webview is
  also built as the chat UI package for web apps (`chat-ui/`, `npm run build:chat-ui`): it reaches VS Code only
  through `chat/webview/index.tsx`, and UI that needs a local Claude Code checks `features()`. See `chat-ui/README.md`.
- `media/` — Control Center webview scripts and CSS (plain JS). `hooks/session-tracker.ts` — the Claude Code hook.
- `api/index.d.ts` and `api/webview.d.ts` — the plugin API, extension side and webview side.
- `src/services/PluginHost.ts` — finds, loads and reloads plugin folders. `src/services/marketplace.ts` installs,
  updates and removes them for the Plugins tab (`src/providers/PluginsTab.ts`).
- `plugins/<id>/` — official plugins, released by `.github/workflows/publish-plugin.yml`. That workflow only makes
  the GitHub release: after it runs, open a PR adding the entry its job summary prints to `plugins/marketplace.json`,
  or the Plugins tab won't offer the new version.

## Tests

- Add a test only when it earns its place, e.g. it guards logic that could regress quietly. Skip tests that
  restate the code or only check wiring.
- Tests can't import `vscode`, so keep testable logic in modules that don't.

## Releases

- A release is a `chore: release X.Y.Z` PR that bumps `version` in `package.json` and `package-lock.json` and runs
  `npm run changelog -- X.Y.Z`, which moves the `changes/*.md` entries into a new `## X.Y.Z` section of
  `CHANGELOG.md`. Don't tag it by hand: the publish workflow makes the tag.
- Before cutting a release, read its `changes/*.md` entries and check the README and `docs/` describe each one,
  including anything removed. Fix the docs in the release PR.
- When cutting a release, check whether it has new features a user would want to hear about. If it does, put a
  `### Highlights` list at the top of its section and `### Changes` above the rest. After an update, **What's New**
  (`src/providers/WhatsNewPanel.ts`) shows each highlight as a card: one bullet that starts with a short bold title,
  then one or two sentences on what the user can now do, e.g. ``- **Pick another agent with `#`.** Type `#` in a
  chat to ...``. Leave Highlights out of a release with only fixes, and give it a patch version: What's New
  shows a patch release with the highlights and changes of its minor version (0.16.1 with 0.16.0).
- Give each highlight a picture when the feature has UI: add a `whatsNew: { file, clip }` crop to its screen in
  `scripts/snapshots.mjs` (file named `<version>-<feature>.png`), run `npm run snapshots:whats-new` to write it to
  `media/whats-new/`, look at the PNG, then add an indented `![what it shows](media/whats-new/<file>)` line under
  the highlight after a blank line. The publish workflow points these paths at the release tag for the GitHub
  release.
- Publish only when asked: after the release PR merges, run **Publish to Marketplace and Open VSX**
  (`.github/workflows/publish.yml`) from `main` and approve the `marketplace` environment. It stops before doing
  anything unless `package.json` has a version higher than the last `v*` tag, `package-lock.json` matches and
  `CHANGELOG.md` has its `## X.Y.Z` heading. It then publishes with Trusted Publishing (`vsce publish --oidc`, no stored
  token), creates the annotated `vX.Y.Z` tag and a draft GitHub release with that CHANGELOG section as notes and the
  `.vsix` attached; the desktop jobs add the installers and the last job publishes it (see the Argus Desktop releases
  bullet). Another job publishes the same `.vsix` to Open VSX with `ovsx` and the `OVSX_PAT` secret of the `openvsx`
  environment; it refuses a version that isn't higher than the latest on Open VSX, and its failure leaves the
  Marketplace release as it is (retry it with Re-run failed jobs). Never create releases or tags by hand. Tick
  `dry_run` to build the `.vsix` and all desktop installers as workflow artifacts and check the Open VSX version and
  token.
  A tagged version is released: later changes go in `changes/`, never into a version heading.
- The chat UI package (`chat-ui/`) is released on its own: bump `version` in `chat-ui/package.json` when its code
  changes in a way a host would notice, then, only when asked, run **Publish Chat UI** (`.github/workflows/publish-chat-ui.yml`)
  from `main` and approve the `npm` environment. It publishes to npm with Trusted Publishing and tags `chat-ui-vX.Y.Z`.
- Every pull request runs **CI** (`.github/workflows/ci.yml`: `npm ci`, `npm run compile`, `npm test` on Windows,
  macOS and Linux). All three must pass before it can merge. Run `npm run compile` locally too: `npm test` alone
  doesn't type-check the chat webview.
- Claude reviews a pull request when the maintainer comments `/claude-review` on it
  (`.github/workflows/claude-review.yml`). It reads this file, so keep the rules below current. It needs the Claude
  GitHub App on the repo, the `CLAUDE_CODE_OAUTH_TOKEN` secret and the `CLAUDE_REVIEWER` variable.

## Rules

- Don't bump `DAEMON_PROTOCOL` (`src/chat/daemonProtocol.ts`) for a new op, session method or optional `OpenOptions`
  field. A bump means a window can't use the running background process, so after the update it can't reach its
  chats until every chat in every window is idle, or the user ends them all with **Restart Chats Now**. The daemon
  answers an unknown op or method with an error and ignores an unknown field, and the window must treat an error from
  an older daemon as the feature being unavailable, as `QUERY_UNSUPPORTED` does. A new event does need a bump: windows
  from before `ChatSession.onEvent` ignored unknown events mark the chat as ended on one, and they keep using a
  newer background process that has the same protocol. Also bump when an existing frame changes meaning or gains a
  required field, and say why in the PR.
- `api/*.d.ts` is the public plugin contract: changes must stay backwards compatible, or bump `API_VERSION` in
  `PluginHost.ts`.
- Plugins must only use the API, never import core code.
- No hardcoded company, repo, user or path values. Add a setting: `contributes.configuration` for the core, or a
  key in `argus-plugin.json`'s `config` block for a plugin. Document it in that package's README.
- `hooks/session-tracker.ts` is run as-is by Node 24 (native type stripping): erasable TypeScript syntax only. It
  runs on every Claude Code event: keep it fast, synchronous, dependency-free, silent on stdout, and never let it
  throw. Argus copies a changed script to `~/.claude/argus` on startup by itself; adding an event to `EVENTS` in
  `HookInstaller.ts` needs the user to re-run "Argus: Set Up Session Tracking", which Argus prompts for.
- Every core setting and every command uses the `argus.` prefix. A plugin's settings are bare keys under
  `argus.plugins.config.<plugin-id>`; its commands still carry the `argus.` prefix.
- Control Center webview code (`media/host.js`, `media/sessions.js`, `media/settings.js` and each plugin's tab
  script) is plain JS with a strict CSP (no inline scripts). Escape interpolated text with `ctx.esc()`.
- Webview accessibility (check new UI in the `*-hc` screens of `npm run snapshots`):
  - New CSS takes colours from variables, never a bare hex or `rgba()`: `--accent` for borders, `--accent-text` for
    text, `--accent-fill` with `--on-accent` for filled buttons, `--accent-soft` for tints, or `--vscode-*`. Chat
    webview CSS (`chat/webview/`) never uses `--vscode-*` directly, since the chat UI package runs outside VS Code: use
    the chat's own variables, and add a new one to both `chat/webview/theme-vscode.css` and `chat-ui/theme-plain.css`.
  - A selected state needs a border or fill, not only `--accent-soft`: it is transparent in high contrast.
  - JS-driven motion (timers that swap glyphs, smooth scrolling) checks `body.vscode-reduce-motion`; CSS motion is
    already off under it. Don't use `prefers-reduced-motion`: it ignores VS Code's `workbench.reduceMotion`.
  - Don't set `outline: 0` without a visible `--accent` border on the element or its container.
  - New status bar items set `name` and `accessibilityInformation`. A state change the user should hear without
    looking goes in an `aria-live` region.
- Do not log, store or transmit the user's local Claude OAuth token (the CI review's `CLAUDE_CODE_OAUTH_TOKEN` secret
  is separate); only `src/services/UsageService.ts` reads it.
- Update the relevant README and add a `changes/<branch>.md` entry (see `changes/README.md`) when behaviour
  changes. Never edit `CHANGELOG.md` directly outside a release PR. List any new network call in the README's
  Network use line.
- The docs site (`docs/`, GitHub Pages at https://import-star.github.io/argus/) covers the same behaviour in more
  depth: update its page too. `docs/settings.md` and `docs/commands.md` are generated: run `npm run docs:reference`
  after changing settings or commands in `package.json`. Images live in `docs/assets/`, shared with the README.
- Windows, macOS and Linux must all work: use `path`, `os.homedir()` and `execFile` with argument arrays, never
  shell strings.
- A new use of a VS Code API needs a shim entry in the same PR: `npm run compile` fails until the member is in
  `desktop/shim/` and `desktop/shim/implemented.json` (see DEVELOPING.md, "Desktop app"). `desktop/` must not be
  imported by core code; `src/desktopHost.ts` (which reads a global symbol) is the only bridge.
- Argus Desktop releases (`desktop/electron-builder.yml`, `scripts/desktop-dist.mjs`, `.github/workflows/publish.yml`):
  - The extension and the desktop app share one version, one `CHANGELOG.md` section and one `vX.Y.Z` tag. The publish
    workflow makes the release a draft, builds the installers on Windows, Linux and macOS (arm64 and x64), uploads them with
    `latest*.yml` and the blockmaps, then publishes it. Never create or edit the release by hand: the updater reads it.
  - Never ship a new native dependency without its prebuilt binaries for every OS and CPU in the matrix, listed in
    `files` and `asarUnpack` of `desktop/electron-builder.yml`, and checked by `npm run test:desktop:packaged` on the
    unpacked build. The .vsix must not change: after touching packaging, `npx vsce ls --no-dependencies` lists no
    `desktop/`, `out/desktop/` or `dist/` files (a test checks `.vscodeignore`).
  - `productName` and `appId` live only in `desktop/electron-builder.yml`. Never change `appId` after a public release: it
    breaks updates. Signing and notarising are read from secrets in the environment and are off when they are missing;
    keep it that way, and add repo secrets through the infra/github Terraform, not by hand.
  - Anything that registers with the OS (`argus://` links, login items) or checks for updates must go through
    `osIntegrationAllowed()` so `ARGUS_DESKTOP_NO_OS_INTEGRATION=1` and unpackaged runs never change the machine. The one exception is the test feed override `ARGUS_DESKTOP_UPDATE_URL`, which only an unpackaged
    run honours: always pair it with `ARGUS_DESKTOP_UPDATE_DRY_INSTALL=1`, or Restart to update runs the downloaded installer. Never run an installer
    or a packaged build from an agent session except the unpacked build, with that variable and a temp home.
