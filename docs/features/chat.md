---
title: Argus chat
parent: Features
nav_order: 3
---

# Argus chat

Sessions open in Argus's own chat panel. It runs your installed `claude` through the
[Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview), so it uses your existing Claude Code
sign-in, settings and hooks. Sessions started in a terminal still appear on the board; opening one while it is
running there warns you first, since two processes would write to one transcript.

- **Argus: New Chat** starts a chat. Opening a card from the board resumes its session in the chat.
- New chats take their model, effort and permission mode from your Claude Code settings (`model`, `effortLevel`,
  `permissions.defaultMode`); a reopened chat keeps the model and effort last picked in it. Pickers in the message
  box change them for one chat. The permission modes are **Ask before edits**, **Accept edits**, **Plan** and **Auto**.
  Cmd/Ctrl+Shift+E cycles the effort level.
- Permission requests, questions and plan approvals appear inline in the chat, and on the chat's
  [board card](control-center.md#sessions-tab).
- In a typed answer or note to a question, and in **Or tell Claude what to do instead** on a permission request,
  Shift+Enter adds a new line and Enter sends.
- A plan waiting for approval offers **Approve, accept edits**, **Approve, ask before edits** or **Keep planning**.
  The plan pane shows the plan as Markdown. Select text to comment; the text stays highlighted and the comment shows under
  that line. **Keep planning** sends the saved comments back with the plan.
- The chat's details pane lists the latest plan under **Plan**, so you can reopen it after the approval request is
  gone (for example after a window reload).
- A chat's title is also set as its Claude Code session name, so `/resume` and other sessions show the same title.
  This needs Claude Code 2.1.280 or newer; older versions keep their own name.

## Working in a chat

With a screen reader, the chat reads out the start of each reply when Claude finishes, or that Claude needs your
permission. The working line says "Working" instead of changing verbs, and the status bar items have spoken labels.

- **Rewind to here** restores files and the conversation to a message. **Fork from here** starts a new chat from it.
- When Claude Code compacts a chat, a line across the transcript marks the spot, with the time and the size of the
  conversation before it. After a reload the chat opens with the messages since the last compaction. Scroll up past
  the line, or click **Show earlier messages**, to load the older ones a part at a time, back through each compaction
  to the start of the chat. This only changes what you see: Claude still works from its summary. **Rewind to here** and
  **Fork from here** aren't offered on messages from before the last compaction.
- Cmd/Ctrl+F searches the transcript, folded tool output included. It covers the messages loaded in the chat, so load
  the ones from before a compaction first to find something there. The Control Center's search covers them all.
- **Ask aside** (Cmd/Ctrl+;) asks a side question without adding it to the transcript. It's answered from the
  conversation so far, using only read-only tools (Read, Grep, Glob), and changes nothing. It can read the chat's
  `/add-dir` folders and, in a project chat, the project's other folders and notes.
- While Claude is working, a message you send is queued. Queued messages can be edited, reordered, removed or sent now
  (**Send now** interrupts Claude and sends it next). Esc stops the current turn.
- Start a message with `!` to run a shell command in the chat's folder. Tab completes it from earlier commands, Esc
  stops it and Ctrl+B moves it to the background. Its output goes to Claude: straight away, or with your next message
  if Claude Code's `respondToBashCommands` setting is `false`.
- Type `@` to add files to a message.
- Each reply ends with its turn's tokens and cost, e.g. `18 in · 8.1k out · cache 3115.8k read, 10.2k written ·
  $1.97`. The tokens are the main agent's; the cost includes subagents. Turn `argus.chat.showTurnUsage` off to hide
  that line in every chat; open chats update straight away. Code blocks and replies have copy buttons.
- Code in the chat (code blocks, edit cards and the Review pane) takes its colours from your editor theme and your
  `editor.tokenColorCustomizations`, and changes when you switch theme. Argus reads the theme's file and picks the
  colour for each kind of code highlight.js marks, so a few kinds, such as function calls, can differ from the
  editor. Themes in the old `.tmTheme` format, and semantic token colours, aren't read: those get VS Code's Dark+ or
  Light+ colours.
- Type `/` for the session's slash commands (see [Slash commands](slash-commands.md)), and paste or drop files to
  attach them.
- Type `#` to pick another session on the board. It's added as `#"<name>"`. For a running session that's the name
  Claude's `SendMessage` and `ListAgents` tools use, so you can tell one agent to message or check on another. A
  stopped session can't be messaged and is added by its title.
- **Text only** (Cmd/Ctrl+Shift+T) hides tool calls and shows just the conversation. `argus.chat.textOnlyDefault`
  opens every chat that way; each chat remembers its own toggle.
- ` ```mermaid ` blocks in replies are drawn as diagrams in your theme's colours, with **Show source** to see the
  code. A block that doesn't parse stays as code, with the error above it. Mermaid loads the first time a reply has
  a diagram.

## Widgets

![A Celsius to Fahrenheit slider widget in an Argus chat](../assets/widget.png)

Claude can show a small interactive widget (a slider, calculator, form or chart) as a card in the chat with its
`show_html` tool, without asking first. The widget runs in a sandboxed frame: it can't read the chat page, call
VS Code, or make network requests (`fetch`, XHR, WebSockets and remote images are blocked; images must be `data:`
URLs). Scripts must be inline or load from `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`, `unpkg.com` or
`cdn.tailwindcss.com`, and inline `onclick=` attributes don't run. A button in the widget can call
`argus.send(text)` to put text in the message box, or `argus.send(text, { append: true })` to add it on a new
line after what's there; you still press send. Clicking a link in the widget opens it in
your browser, and a `#id` link scrolls to that part of the widget. The widget uses your theme's `--vscode-*` colours and font, grows up to 600px tall (Claude can set a taller limit per widget) and scrolls past that. **Full screen** fills the chat panel with
it (Esc closes it) and **Show source** shows its HTML. Claude can keep a widget up to date while it works: showing it again
under the same name redraws the card where it is, and `update_html` sends it data, which the widget reads with
`argus.onUpdate(fn)`. Updates are replayed when the chat reloads.
By default Claude uses a widget only when interacting with it helps. Turn on `argus.chat.preferWidgets` to have it
show one whenever a visual explains something better than text (a comparison, timeline, status or step-by-step
flow). The setting applies to new chats; an existing chat keeps the instructions it started with.

## Details pane

The details pane beside a chat shows:

- **Changed files** (collapsed until you open it): click one to open it in [review](review.md). Files in a git repo
  nested inside the session's folder are diffed in their own repo.
- The worktrees linked to the session, and its PRs.
- Plan usage and context, background shells, monitors and agents (with their output and a stop button). A
  background agent shows its worktree branch and how long it has run, with the commands it started itself listed
  under it. It stays listed as running while it waits on those commands, and once it finishes, **Report** shows the
  report it handed back. Whether an agent has finished comes from Claude Code's files, so the list is still right
  after the chat reloads.
- Sections added by [plugins](../plugins/writing.md#chat-details).

A project's conversation shows this under the **Details** tab of its [Overview pane](projects.md#overview-pane).

## Workflow pane

A workflow, or the chat's background agents, opens in a side pane with each phase and its agents. Click an agent
for its task, result and latest output. **Open conversation** shows the agent's whole conversation (prompt, replies,
tool calls and their output) the way the chat shows its own, and refreshes while the agent runs.

## PR comments and conflicts

Turn on `argus.chat.prActivity` (off by default) to have Argus tell a chat when its PR gets new comments or a merge
conflict. It covers open PRs that an Argus chat opened or linked (the PRs on its card), in chats that aren't
archived. Argus asks for a PR's comments only when the PR sync (`argus.sessions.prRefreshMinutes`) sees that the PR
changed or its merge state moved, so the extra `gh` calls are few.

- **What counts.** Conversation comments, review summaries and inline review comments. Comments from bots and from
  the account `gh` is logged in as are left out. A conflict is sent when the PR goes from mergeable to conflicting;
  if new commits fix it and it conflicts again, that is sent too.
- **One message per PR per sync**, holding the conflict and every new comment with its author and link.
- **Each event once.** The chat background process records what it sent in `~/.claude/argus/pr-activity.json`, so
  another sync, a second window or a reload doesn't send it again. The first sync after you turn the setting on, or
  after a PR is linked, only records what is already there.
- **Busy or closed chats.** A chat that is working gets the message when its turn ends. A closed chat is reopened in
  the background, like a project thread, and stops again after `argus.chat.backgroundIdleMinutes`. A chat that's
  open in another Claude process, such as a terminal, is skipped until it closes.
- **Argus only passes the news on.** The message doesn't ask the chat to fix or reply. What it does is up to your
  instructions: CLAUDE.md, project instructions and so on.

Anyone can comment on a public repo, so comment text is untrusted. Argus puts it between markers with a random tag a
comment can't guess, and says in the message that the text is data, not instructions. A chat that runs without
permission prompts (bypass permissions) never gets comment text: its message has the number of new comments and a
link to each, and the conflict notice as usual. This is the same rule that holds back a prompting thread's report
from a bypass project conversation.

Only chats that ran in Argus since this feature arrived are known to be Argus chats: Argus marks a session when its
chat starts. Sessions from a terminal never get these messages.

## Background chats

A chat whose tab you close keeps running until it has been idle for `argus.chat.backgroundIdleMinutes` (default
60), so other agents can message it and its timers keep firing. A reply that finishes after its tab closed shows in
**Needs you**.

Argus chat runs in one background process per user, not inside each window. Argus starts it when a chat opens, and
it runs on VS Code's own Node, so there's nothing to install. Closing or reloading a window doesn't stop its chats:
a reply that's still running finishes, and reopening the chat (or the restored tab after a reload) shows it. The
same chat open in two windows shares one Claude process, and either window can answer its permission prompts.
Archiving a chat stops it at once in every window. A chat that no window has open stops after it has been idle for
`argus.chat.backgroundIdleMinutes`. One with a background command, agent or workflow running isn't idle, nor is one
reading the result.

Windows talk to the process over a local socket only: `~/.claude/argus/chat.sock` on macOS and Linux, a named pipe on
Windows. Each connection must send a random token from `~/.claude/argus/chat-daemon.json`, which only your user can
read. The process exits about 10 seconds after its last chat stops and no window is connected. After an Argus
update, the old process keeps its chats running until they are all idle, then exits. Windows reconnect to the new
one and resume their chats. When two versions of Argus are open at once, such as VS Code and the desktop app, a
window on the older one starts the newer process rather than its own, then asks you to reload it. Until then the Sessions tab shows a notice that chats are still on the older version,
with **Restart Chats Now** to switch at once. If the update changed how windows talk to the process, a window can't
use the old one, so Argus chat waits and shows a warning with **Restart Now**; the Sessions tab shows the same notice,
which stays after the warning is gone. **Restart Chats Now** asks first, while the warning's **Restart Now** restarts
straight away. Either one ends the old process from the window at once, whichever version it is, together with its
chats' Claude processes and everything they started, such as a background command that never finishes. Whenever the
process exits while a chat is still working or has background tasks, it stops that chat's Claude process and everything
below it too, so nothing is left running. Its log is `~/.claude/argus/chat-daemon.log`.

## Start a chat from a link

Opening `vscode://importstar.argus-control-center/new-agent?prompt=<text>&cwd=<folder>` starts a new chat with that
first message, in `cwd` or the window's first folder. VS Code asks before it opens each link. Don't tick "Don't ask
again": any web page could then start a chat with its own prompt.

## Signing in

Argus chat uses Claude Code's own sign-in. Argus shows a warning with **Sign In**, plus a red **Sign in to Claude**
chip in the chat's header, when:

- a chat's Claude process starts without a working sign-in, before you send anything. That's no claude.ai login and no
  API key on Anthropic's API, or a login that has expired or been revoked: Claude Code tries to refresh it as it
  starts and, when that's refused, reports that it isn't signed in;
- a reply fails with `Failed to authenticate`, e.g. when the sign-in stops working mid-chat;
- a request such as picking a model fails with Claude Code's `run /login` error.

**Sign In**, the chip, `/login` and **Argus: Sign In to Claude** all start the same sign-in:

1. Argus asks Claude Code to start a claude.ai sign-in, through the chat's own Claude process when it has one (so the
   chat carries on without a restart), otherwise through a short-lived one.
2. The sign-in page opens in your browser. A picker in VS Code waits, and closes by itself once the browser has come
   back to Claude Code on localhost. It can open the page again, or cancel.
3. If the browser can't reach VS Code's machine (a remote window, say), **Paste a code instead** opens the version of
   the page that shows a code, and asks you to paste it.

Claude Code saves the new sign-in where every Claude process reads it. The chip then clears in every chat, in every
window. Idle chats restart their Claude process, since it read the model list and account while signed out; a chat
that's working or has background tasks keeps its process. The plan usage in the status bar refreshes. Send the
message that failed again. Only a Claude subscription (Pro, Max, Team or
Enterprise) signs in this way; for Anthropic Console billing or a cloud provider, run `claude /login` in a terminal.

## Finding Claude Code

`argus.chat.claudePath` sets the `claude` executable. Empty: `claude` on your PATH, then `~/.local/bin`, where
Claude Code's installer puts it. On Windows it must be `claude.exe`: Node can't start a `.cmd` such as npm's
`claude.cmd`, so Argus looks for `claude.exe` instead. On startup and every 4 hours Argus compares `claude --version` with the newest
release on your `autoUpdatesChannel` and, once per release, says when it's out of date; **Update** (or **Argus:
Install or Update Claude Code**) runs `claude update` in a terminal.
