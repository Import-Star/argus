# Argus chat UI for web apps

The chat Argus draws in VS Code (transcript, message box, message queue, permission and question cards, `show_html`
widgets) as an ES module another web app can mount. Argus builds its own chat panel from the same code, so a fix in
one is a fix in both.

```bash
npm install @importstar/argus-chat-ui
```

## Build

From the repo root:

```bash
npm run build:chat-ui
```

That writes `chat-ui/dist/`: `index.js` (Preact bundled in, so the host can use React or anything else),
`index.css`, `theme-plain.css` and the type declarations under `types/`. `npm run compile` builds the JS and CSS
too, but not the types.

## Mount it

```ts
import { mountChat, type HostMessage, type WebviewMessage } from "@importstar/argus-chat-ui";
import "@importstar/argus-chat-ui/style.css";
import "@importstar/argus-chat-ui/theme-plain.css";

document.body.classList.add("vscode-light");

const chat = mountChat(document.getElementById("chat")!, {
  host: {
    post(message: WebviewMessage) {
      // The user did something: sent a message, answered a permission card, pressed stop, clicked copy.
      socket.send(JSON.stringify(message));
    }
  },
  features: { rewind: false, fork: false, shell: false, fileMentions: false, agentMentions: false, slashCommands: false, review: false, aside: false, addAgent: false, permissionModes: false, modelPicker: false }
});

socket.onmessage = (event) => chat.receive(JSON.parse(event.data) as HostMessage);
```

After mounting, the host sends a `layout` message naming the session (`{ type: "layout", view: "single",
sessionIds: [id] }`), then `meta` (title, status, model) and `history`. After that, each new message from the agent
arrives as `{ type: "sdk", sessionId, message }`. Argus waits for a `ready` message before sending these because its
plugin scripts load after the chat; `mountChat` doesn't send one, since the host knows when it called it.

### Messages

The protocol is `HostMessage` and `WebviewMessage` in `src/chat/protocol.ts`. Messages in the transcript are Agent
SDK messages (`SDKMessage`): `assistant` messages with `text`, `thinking` and `tool_use` blocks, and `user` messages
with `tool_result` blocks, which are the same content blocks the Claude API uses. A host on another agent backend,
such as Claude Managed Agents, turns its events into those messages before sending them.

A `system` message with subtype `compact_boundary` draws the line that marks a compaction. A host that can load older
messages sets `earlier` on `history` to any string. When the user scrolls to the top, the chat sends
`{ type: "earlier", sessionId, before }` with that string, and the host answers with an `earlier` message holding the
same `before`, the older `messages` and a new `earlier` string if there are more.

The types refer to `@anthropic-ai/claude-agent-sdk` for `SDKMessage`, so install it as a dev dependency to
type-check against them. Nothing from it is needed at run time.

A host only needs to handle the `WebviewMessage` types it supports and can ignore the rest. With the features above
turned off, the main ones are `send`, `interrupt`, `permission`, `queue`, `setEffort`, `copy`, `openUrl` and
`openFile`.

### Features

Every feature is on unless `features` turns it off. Turn off what the host can't back:

| Feature | What it draws | Needs |
|---|---|---|
| `rewind` | Rewind to here | File checkpoints (Claude Code) |
| `fork` | Fork from here | Starting a session from part of another |
| `shell` | `!` commands in the message box | A shell in the session's folder |
| `fileMentions` | `@` file picker and Add file | Answers to `fileSuggestions` |
| `agentMentions` | `#` picker for other sessions | A `rail` list of sessions |
| `slashCommands` | `/` menu | `meta.commands` |
| `review` | Review pane and Diff buttons | Answers to `changes` and `fileDiff` |
| `aside` | Ask aside | Answers to `aside` |
| `rename`, `archive`, `addAgent` | Those header buttons | Handling `rename`, `archive`, `grid` |
| `permissionModes`, `modelPicker` | Those pickers in the message box | Handling `setPermissionMode`, `setModel` |

The effort picker shows when `meta.models` lists efforts for the current model. Parts drawn from data the host
sends, such as worktrees, pull requests and the plan usage meters, only show when the host sends that data.

### Colours and fonts

The chat reads these CSS variables, set on `:root` or `body`: `--bg`, `--panel`, `--row`, `--row-hover`, `--input`,
`--border`, `--text`, `--strong`, `--muted`, `--dim`, `--accent`, `--accent-text`, `--accent-fill`,
`--accent-hover`, `--on-accent`, `--green`, `--blue`, `--amber`, `--danger`, `--success`, `--add-bg`, `--del-bg`,
`--code-bg`, `--code-fg`, `--menu-bg`, `--menu-fg`, `--popup-bg`, `--find-match`, `--find-current`, `--focus`,
`--font`, `--font-size` and `--mono`. `theme-plain.css` sets them all for a light and a dark look; copy it and
change the values. Argus sets them from the VS Code theme in `chat/webview/theme-vscode.css`.

These names are generic, so mount the chat where the page's own CSS doesn't use them for something else.

Put `vscode-light` or `vscode-dark` on `body`: code colours and Mermaid diagrams follow it. `vscode-reduce-motion`
turns off animation.

`show_html` widgets are told to use VS Code's variable names (`--vscode-foreground`, `--vscode-button-background`
and so on). Outside VS Code the chat fills those from the variables above.

### Mermaid diagrams

Mermaid is a few MB, so it's a separate file, `dist/mermaid.js`, loaded the first time a reply has a diagram. Serve
it and pass its address as `mermaidUrl`. With Vite:

```ts
import mermaidUrl from "@importstar/argus-chat-ui/mermaid.js?url";

mountChat(root, { host, features, mermaidUrl });
```

Without `mermaidUrl`, a ` ```mermaid ` block stays as code. A page with a Content Security Policy must allow that
script.

## Releasing

Bump `version` in `chat-ui/package.json` in a pull request. After it merges, run **Publish Chat UI**
(`.github/workflows/publish-chat-ui.yml`) from `main` and approve the `npm` environment. It refuses a version that's
already on npm, builds and tests, publishes with npm Trusted Publishing (no stored token, with provenance) and tags
the commit `chat-ui-vX.Y.Z`. Tick `dry_run` to only build and list what the package would contain.

The package's version is its own: it doesn't follow the extension's.

## Not in the package

- Argus search (Cmd/Ctrl+K) and plugin chat extensions: these are Argus features.
