# Argus

Mission control for [Claude Code](https://claude.com/claude-code) in VS Code. See every Claude Code session at a
glance, know which ones are waiting on you, and work with them in Argus's own chat.

- **Sessions board**: every session sorted into **Needs you**, **Working**, **Scheduled**, **Idle**, **PR open** and
  **Archived**, updating live as Claude works.
- **Chat**: sessions open in Argus's own chat, with permission prompts, plan approvals, rewind, fork and review.
- **Projects**: start chats that share a goal, instructions, notes and folders, and see them grouped by state.
- **Notifications**: when a session needs permission, asks a question or finishes, with a button straight to it.
- **PRs and worktrees**: each card shows the PRs and git worktrees the session made, including PRs its sub-agents
  and workflow agents open, even when the `gh pr create` output was cut before the URL.
- **Diff review**: review a worktree's or PR's changes in Argus chat, comment on lines, and send the comments to
  the session.
- **Plan usage**: your Claude plan usage in the status bar.
- **Plugins**: install official plugins (such as Memory, which shows Claude Code's saved memories) from the Plugins
  tab, or add your own Control Center tabs, card chips and archive steps through a plugin API.

![The Argus Control Center: sessions sorted into Needs you, Working, Idle and PR open](docs/assets/dashboard.png)

**Full documentation: [import-star.github.io/argus](https://import-star.github.io/argus/)**

## Contents

- [Getting started](#getting-started)
- [Features](#features)
  - [Sessions board](#sessions-board)
  - [Control Center](#control-center)
  - [Settings tab](#settings-tab)
  - [Diff review](#diff-review)
  - [Argus chat](#argus-chat)
  - [Projects](#projects)
  - [Chat widgets](#chat-widgets)
  - [Search](#search)
  - [Claude plan usage](#claude-plan-usage)
  - [Start a chat from a link](#start-a-chat-from-a-link)
- [Argus Desktop](#argus-desktop)
- [Plugins](#plugins)
  - [Installing one](#installing-one)
  - [Installing one by hand](#installing-one-by-hand)
  - [Configuring one](#configuring-one)
  - [Writing one](#writing-one)
- [Requirements](#requirements)
- [Settings](#settings)
- [Commands](#commands)
- [What Argus reads and writes](#what-argus-reads-and-writes)
- [Troubleshooting](#troubleshooting)
- [Uninstalling](#uninstalling)
- [License](#license)

## Getting started

1. Install Argus, and make sure you have the [requirements](#requirements), in particular Node.js 24 or newer.
2. On first install Argus opens its Welcome page, which shows whether session tracking is set up and how to add
   plugins. Click **Set Up Session Tracking** there, or run **Argus: Set Up Session Tracking** from the command
   palette (or click the link in the empty Sessions view). This installs the Claude Code hooks Argus needs; no sessions appear without it.
   After later updates Argus opens **What's New** once, with the notes of every release since the version you had, then the highlights of the two releases before.
3. Start or resume a Claude Code session. It appears in the Argus sidebar after its first prompt. Sessions that
   were already open show up once they next fire a hook. To add earlier chats now, run **Argus: Import Existing
   Claude Chats**: it reads Claude Code's transcripts from the last `argus.sessions.retentionDays` days and adds
   any chat Argus has no record of, as idle or archived.

## Features

Argus webviews take their colours from your VS Code theme, add borders in high contrast themes, and stop
animating when VS Code's `workbench.reduceMotion` is on (or `auto` with reduced motion set in your OS).

### Sessions board

A sidebar view (the Argus icon in the activity bar) groups your Claude Code sessions into **Needs you**,
**Working**, **Scheduled**, **Idle**, **PR open** and **Archived**. Cards move on their own as session state changes.

- A session stopped mid-turn (Esc, a crash or a closed tab) shows as **interrupted** in **Needs you**, so you know
  to resume it.
- **Needs you** lists a tool waiting for approval first, then a question, then an interrupted session, then a
  finished turn that wrote or edited a file or opened a PR, then a finished turn that only replied in text.
- The activity bar badge counts sessions that need you. A status bar item shows how many there are and the longest
  wait; click it to jump to one.
- Open a session from its card: it opens in Argus chat, resuming the session.
- Under each session, the sidebar lists its worktrees and its Docker Compose projects, with a green light when a
  project has a running container. The chat's Details pane shows the same projects. Docker is checked every 10
  seconds while the VS Code window has focus. On Windows with Docker Engine inside WSL rather than on PATH, set
  `argus.docker.wslDistro` to the distro's name.
- Each VS Code window shows only its own sessions: those started in the window's workspace folders, or in any
  checkout or worktree of the same git repo. Set `argus.sessions.scope` to `folder` in a window's Workspace
  settings to show only that window's folders (not the rest of its repo), or `all` to see every session in every
  window. A window with no folder open shows everything.
- A card's title is the session's first prompt. Double-click the title (or use **Rename Chat**) to rename it in
  Argus. Claude Code's `/rename` also works, and changes the name in `/resume` and for other sessions too.
- Cards show open PRs with their checks, review decision and unresolved review comments (`💬 2`). A
  `+ 2 merged · 1 closed` chip shows the merged and closed ones too; click it again to hide them. A card stays in
  **PR open** while one of its PRs merged or closed after the session's last prompt, so newly finished work is easy
  to spot. PR states are saved to `~/.claude/argus/prs.json`, so cards show the last synced state on startup while
  the first `gh` lookup runs.
- Keyboard: `/` to search, `j`/`k` to move, `Enter` to open, `e` to archive, `x` to select for bulk actions, `Esc`
  to clear the selection, `n` for a new chat.

**Archiving.** You archive a session by hand; nothing archives one for you. A session whose PR was merged or
closed since your last message stays in **PR open** until you message it again, then moves to **Idle**. When the session has worktrees, archiving offers to remove them, shows
how many uncommitted files each one has, and offers a force removal that deletes those files. Installed plugins can
add their own cleanup steps; you are asked first. It also offers to remove Docker Compose projects the session
started (`docker compose up`, `run` or `create`) or that run from one of its worktrees, with their volumes, unless
another active session uses them. Sending a new prompt to an archived session brings it back.

**Notifications.** A warning when a session needs permission or asks a question, and an info message when it
finishes. The **Open Session** button jumps straight to the session. No popup shows for a session whose chat is
already in front of you, or for a project thread's prompt while its project conversation is in front of you. Set `argus.notifications` to `input` (permission and questions only) or `off`.

### Control Center

Run **Argus: Open Control Center** for the full-size view. It holds the Sessions tab, a Projects tab, a tab for each
installed plugin, and a Settings tab. On top of the sidebar, the Sessions tab has:

- Columns side by side. Press `g` (or click **by repo**) to split them into one row per repo, with repos that
  need you first. Once a chat belongs to a project, press `p` (or click **by project**) to split them by project instead.
- Search through every prompt and reply in each session's transcript, archived sessions included, with the
  matching text shown on the card. It starts at three characters.
- The sub-agents running in each session, by type. Each background agent also gets a badge with what it is doing and
  how long it has run; hover it for the agent type, model and worktree branch.
- Multi-select for bulk archiving: ctrl/⌘-click cards, shift-click for a range, or press `x` on the selected card.
  A bar shows how many are picked with **Archive** (or `e`), **Unarchive**, **Move to project…** (when `argus.projects.enabled` is on), **Select all shown** and **Clear**
  (`Esc`). Worktree and plugin cleanup for the whole batch is offered in one prompt.

### Settings tab

**Argus: Settings** (`argus.openSettings`) opens the Control Center on a Settings tab that edits every Argus
setting, Chat first, with a search box that filters them. Toggles, dropdowns (with each option's description), text and number fields save to your
user settings as you change them. **Reset** removes your value, and a note shows when a workspace setting
overrides it. Object and list settings open `settings.json`; **Open in VS Code Settings** opens the standard
Settings UI filtered to Argus.

### Diff review

![Reviewing a session's changes and sending line comments to Claude](docs/assets/git-diff.gif)

- In a chat's details pane, each worktree and each PR has a **Diff** button. Worktrees also have **Open** (new window)
  and **Delete**.
- Comment on lines and send the comments to the agent from the review panel.
- Long lines wrap. A changed Markdown file has **Show rendered** to read and comment on it rendered: select text to
  comment on it, and the comment shows under that line with the text highlighted.

### Argus chat

Sessions open in Argus's own chat panel. It runs your installed `claude` through the [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview),
so it uses your existing Claude Code sign-in, settings and hooks. Sessions started in a terminal still appear on the
board; opening one while it is running there warns you first, since two processes would write to one transcript.
With a screen reader, the chat reads out the start of each reply when Claude finishes, or that Claude needs your
permission. The working line says "Working" instead of changing verbs, and the status bar items have spoken labels.

Chats run in one background process per user, which Argus starts when a chat opens. It runs on VS Code's own Node, so
there's nothing to install. Closing or reloading a window doesn't stop its chats: a reply that's still running
finishes, and reopening the chat (or the restored tab after a reload) shows it. The same chat open in two windows
shares one Claude process, and either window can answer its permission prompts. Archiving a chat stops it at once in
every window. The process exits about 10 seconds after its last chat stops and no window is connected. After an
Argus update, the old process keeps its chats running until they're idle, then exits, and windows reconnect to the
new one and resume their chats. Until then the Sessions tab says chats are still on the older version. If the update
changed how windows talk to the process, Argus chat waits for that handover, and the Sessions tab and a warning say
so. **Restart Chats Now** in the Sessions tab, or **Restart Now** in the warning, ends the old process from the
window, together with its chats' Claude processes and everything they started, such as background commands. Its log
is `~/.claude/argus/chat-daemon.log`.

- **Argus: New Chat** starts a chat. Opening a card from the board resumes its session in the chat.
- Permission requests, questions and plan approvals appear inline in the chat. The plan pane shows the plan as
  Markdown; select text to comment on it, and the comment shows under that line with the text highlighted. In a
  typed answer or note to a question, and in **Or tell Claude what to do instead**, Shift+Enter adds a new line and
  Enter sends.
- On the Control Center Sessions tab, a card waiting on a permission or question from an Argus chat expands in
  place: **Allow once**, **Always allow** (the button shows the rule it saves) or **Deny**, or choose an option and
  **Send answer**. For a plan approval, click the card to open the chat.
- Every card shows **archive**, and **mark read** when it has a finished reply you haven't read. Click anywhere
  else on a card to open its chat.
- In a chat: **Rewind to here** restores files and the conversation to a message, and **Fork from here** starts a
  new chat from it. Cmd/Ctrl+F searches the transcript, folded tool output included. **Ask aside** (Cmd/Ctrl+;)
  asks a side question without adding it to the transcript. Queued messages can be edited, reordered or sent now.
  Each reply shows its turn's tokens and cost (turn `argus.chat.showTurnUsage` off to hide them), and code blocks
  and replies have copy buttons. Code in replies and diffs takes its colours from your editor theme. Type `/` for the
  session's slash commands, and paste or drop files to attach them. Type `#` to pick another session on the board;
  it's added as `#"<name>"`, the name Claude uses to message it when it's running, or its title when it isn't.
- Start a message with `!` to run a shell command yourself, as in Claude Code's shell mode. It runs in the chat's
  folder with your shell (Git Bash on Windows, as in Claude Code), without a permission prompt, and its output streams into the transcript. **Stop** (or Esc)
  ends it; **Background** (or Ctrl+B) lets you keep chatting while it runs. When it finishes, the command and output
  go to Claude, which replies to them. With Claude Code's `respondToBashCommands` set to `false`, the output waits
  and goes with your next message instead. Tab completes from earlier `!` commands in the same folder, and typing a
  path with a `/` lists matching files and folders.
- Commands Claude Code only has in its terminal screen are run by Argus itself:
  - `/remote-control` (`/rc`) continues the chat from claude.ai/code or the Claude app. The header shows
    **Remote Control** while it's on. Claude Code's `remoteControlAtStartup` setting turns it on for every chat.
  - `/chrome` lets Claude control your browser through Claude in Chrome, and `/chrome browser` picks which browser.
    The header shows **Chrome** while it's on. Each chat remembers its own choice. New chats follow Claude Code's
    `/chrome` **Enabled by default**.
  - `/restart` restarts the chat\'s Claude process on the same session, picking up MCP config changes and a
    newly installed Claude Code version.
  - `/add-dir` gives Claude another folder.
  - `/permissions` opens a panel to see, add and remove allow, ask and deny rules and folders across your settings files; `/hooks` lists the hooks set in them; `/memory` opens the `CLAUDE.md` file you pick, creating it if missing.
  - `/agents` opens a subagent file or makes a new one.
  - `/resume` opens another session from the board.
  - `/export [file]` saves the conversation as Markdown, `/copy [N]` copies Claude's latest (or Nth-latest) reply,
    `/branch` (`/fork`) copies the chat into a new one, and `/plan` turns on plan mode, or opens the plan pane if it's on.
  - `/context`, `/usage` and `/skills` open a side panel: a context window breakdown by category (also opened by
    clicking the Context meter in the details panel), plan limit bars with session cost and what is contributing, and the loaded
    skills ranked by context cost.
  - `/mcp` opens a side panel of MCP servers: status, errors and tools, with Enable/Disable, Reconnect and
    Authenticate, which opens the server's sign-in page in your browser and waits in the panel until the server
    reconnects (shown for a server that needs authentication or a remote one that failed, e.g. on a rejected token). The header shows **MCP: N issues** when a server failed or needs authentication.
  - `/model`, `/effort`, `/output-style`, `/advisor`, `/autocompact` and `/color` open a picker, and `/config` a
    searchable settings panel; typed with an argument they go to Claude Code as usual. `/color` tints the chat
    header. Plain-text command output is shown in a monospace block.
  - `/loops` lists the loops saved in the folder and the ones in this chat, and deletes them. `/daemon` shows the
    Claude background service with Stop, Logs and Open config.
  - `/login` signs Claude Code in with your Claude subscription without leaving VS Code (see **Signing in** below).
    `/logout`, `/plugin`, `/feedback` (`/bug`), `/privacy-settings`, `/install-github-app`, `/install-slack-app`,
    `/web-setup`, `/remote-env`, `/teleport`, `/ultraplan`, `/ultrareview` and `/autofix-pr` open `claude /<command>`
    in a terminal, since they need Claude Code's own screens.

  `/restart`, `/chrome` and `/add-dir` restart the chat's Claude process: they wait for the turn to end, and ask first while
  background tasks are running.
- **Signing in.** When Claude Code isn't signed in or its sign-in has expired, Argus spots it as a chat starts (or
  when a reply or model pick fails with `Failed to authenticate` or `run /login`) and shows a warning with **Sign In** and a red
  **Sign in to Claude** chip in the chat header. Either one, `/login` or **Argus: Sign In to
  Claude** opens the claude.ai sign-in page in your browser, with a picker that closes by itself once you're signed
  in. If the browser can't get back to VS Code (a remote window, say), **Paste a code instead** opens the page that
  shows a code to paste. Afterwards idle chats restart their Claude process so the model picker lists your account's
  models; send any message that failed again. Only a Claude subscription (Pro, Max, Team or Enterprise) signs in this
  way; for Console billing or a cloud provider, run `claude /login` in a terminal.
- ` ```mermaid ` blocks in replies are drawn as diagrams in your theme's colours, with **Show source** to see the
  code. A block that doesn't parse stays as code, with the error above it. Mermaid loads the first time a reply has
  a diagram.
- The details pane shows the latest plan (click to reopen it), plan usage, background shells, monitors and agents
  (with their output and a stop button), and the worktrees linked to the session. A background agent shows its
  worktree branch and how long it has run, with the commands it started itself listed under it. It stays listed as
  running while it waits on those commands, and once it finishes, **Report** shows the report it handed back.
  Whether an agent has finished comes from Claude Code's files, so the list is still right after the chat reloads.
- A workflow or background agent opens in a side pane with its phases and agents. Click an agent for its result and
  output; **Open conversation** shows its whole conversation the way the chat shows its own.
- A chat's name is sent to Claude Code with `/rename`, so `/resume` and other sessions show the same title.
- A chat whose tab you close keeps running until it has been idle for `argus.chat.backgroundIdleMinutes`, so other
  agents can message it and its timers keep firing. A reply that finishes after its tab closed shows in
  **Needs you**.
- With `argus.chat.prActivity` on, when a PR sync finds new comments or a new merge conflict on an open PR, Argus
  sends them to the Argus chat that opened or linked the PR, reopening it in the background if it was closed. The
  chat decides what to do from your instructions. Bots and your own `gh` account are left out, and comment text
  arrives marked as untrusted, since anyone can comment on a public repo. A chat that bypasses permission prompts
  gets only the number of new comments and their links, never their text.

**Agents.** Run several agents on one task, side by side.

![Several agents working side by side in one grid](docs/assets/multi-agent.gif)

- **+** in a chat's header, or a group grid's bar, starts another chat in the same folder (optionally with a first
  message) and opens the group in a grid. The arrow next to it adds an existing chat to the group instead. Agents in a group share one Sessions card: it sits in the column of its most urgent
  agent, lists each agent with its status, and opens them all side by side, in the order they joined, when clicked.
  Click an agent's name on the card to open only that agent in its own tab. Archiving the card
  archives every agent. Groups are stored in `~/.claude/argus/board.json` (`groupOf`).
- Ask Claude in an Argus chat to start another agent: "create another argus agent in this chat and ..." adds it to
  this chat's grid, "create another argus agent and ..." opens it in its own tab. Claude gives the new agent its
  first message, and can start it in another folder, such as a git worktree it made, when you want it kept apart.
  Ask for a model or effort level ("... with sonnet on low effort") and the new agent starts with them; otherwise it
  uses your defaults.
- **Argus: Open Chats Side by Side** shows several chats in a grid, each with its transcript and a message box.
  A tile shows its latest messages and loads earlier ones as you scroll up. Tiles that need you are outlined. A details panel on the right (changed files, worktrees, PRs, subagents, usage) follows the tile you click or the
  tab you pick; the panel button in the bar hides it. Each tile's header can focus it (fill the tab with that agent and
  its details; click again to go back), pop it out to its own tab, or archive it (as
  its board card would, removing the tile). Double-click a tile's title, or the group name in the bar, to rename it.

`argus.chat.claudePath` sets the `claude` executable (empty: `claude` on your PATH, then `~/.local/bin`, where Claude
Code's installer puts it, then Homebrew's `/opt/homebrew/bin` and `/usr/local/bin`). Without Claude Code, Argus offers to install it: **Argus: Install or Update Claude Code** runs
Anthropic's official installer in a terminal (`irm https://claude.ai/install.ps1 | iex` on Windows,
`curl -fsSL https://claude.ai/install.sh | bash` elsewhere), then opens `claude` once so you can sign in. On startup
and every 4 hours Argus compares `claude --version` with the newest release on your `autoUpdatesChannel` and, once
per release, says when it's out of date; **Update** (or the same command) runs `claude update` in a terminal. New chats take their model, effort and permission mode from your Claude Code settings (`model`, `effortLevel`, `permissions.defaultMode`); a reopened chat keeps the model and effort last picked in it.

### Projects

**Alpha: still being tested and likely to change.** Projects are off by default; turn them on with the `argus.projects.enabled` setting. Turning the setting off hides the Projects tab, commands, card labels and Overview pane; chats already in a project keep their project setup.

A project gives every chat you start in it the same setup, like Claude Code's cloud Projects but for sessions on this
machine. Full page: [Projects](docs/features/projects.md).

- **Argus: New Project** asks for a name, an optional goal and folders (the window's folders are ticked to start with). **Argus: New Chat in Project** starts
  a chat in the project's first folder, with its other folders added. **Argus: Edit Project Instructions** opens the
  project's `instructions.md` in the editor; the first 16,000 characters reach Claude.
- New chats are told the goal, the instructions and the notes index, and save shared notes to the project's `memory`
  folder without asking for approval. A fork of a project chat stays in the project. Changes to the setup always reach new chats; a started chat may pick them up when it restarts or compacts. A chat outside a project is unchanged.
- **Argus: Open Project Conversation** opens the project's one conversation, which has `start_thread`, `list_threads` and `message_thread` tools (run without asking) to start chats in the project's folders and message them, and `update_setup` to add folders and replace the instructions after you confirm each change in a card. Threads keep running when the window closes; an Argus update stops one nobody has opened that is waiting on an approval with no message queued and no background task, and `message_thread` or opening it resumes it. When a turn the conversation started ends or fails (with no background task still running), the thread's last message, or a line saying it stopped, is sent to the conversation as a report (once, even with several windows open), reopening the conversation in the background if it was closed; a turn you type into a thread yourself doesn't report. The report carries the thread's own permission class. If the conversation bypasses permissions and the thread doesn't, the SDK would hold the report with nothing in Argus to release it, so the conversation gets a fixed note instead and reads the thread with `list_threads`. A thread you stop reports that it was stopped, and one that fails with a message queued reports the error. A thread waiting on a permission prompt, question or plan approval also shows it as a card in the conversation, with the thread's name, the same buttons and **Open thread**; only your click answers it, the conversation's Claude has no tool that can, and answering in either place clears it in both.
- A project opens as its conversation. The chat's header shows the project's name as a picker that switches projects or creates one, and the **Overview** pane beside the chat has four tabs:
  - **Threads**: every thread grouped as Ready for review, Waiting on you, Working, Idle and Resolved, with its state line, folder, PRs and age; **resolve** or **unarchive** it in place. A thread idle for more than a week shows under Resolved until it has new activity.
  - **Context**: the goal, folders, the instructions file with its character count out of 16,000, and the notes; press a file to open it.
  - **Settings**: the name, goal, folders and the model, effort and permission mode for new chats (`threadModel`, `threadEffort` and `threadPermissionMode` in `project.json`); unset follows your defaults, which let threads edit files and run commands without asking unless Claude Code's settings say otherwise. **Pause** stops the project starting or messaging threads (see the Projects page), **Archive** hides it, and **Delete** removes its folder after a confirmation; its chats stay as ordinary chats.
  - **Details**: the usual Details pane.
- Press a thread's row and it opens beside the conversation in the same tab, with its own message box, so the conversation stays on screen. Press the row again to close it, or move it to its own tab from its header.
- The **Projects** tab in the Control Center is a short list of projects, each with its goal and a count of its threads by state; press one to open its conversation. Project chats carry a project label on their Sessions board card; click it to open the project conversation. The Sessions board shows a project as its conversation only: the project's threads are left off the board while the conversation's card is on it, and that card sits under Needs you when any thread waits on a permission prompt, question or plan, or Working when any thread is working.
- **Worktree per thread** in a project's Settings tab (`worktrees` in `project.json`, off by default): `start_thread` runs `git worktree add` on a new `argus/<title>` branch at `<folder>/.claude/worktrees/<title>` and starts the thread there; it adds `.claude/worktrees/` to the repo's `info/exclude`, removes the worktree again if the thread fails to open, and returns an error when the folder isn't the top level of a git repo. Put installs and env-file setup in the project's instructions.
- **Argus: Move Chats to Project…** (command palette, sidebar right-click, or the Sessions board's bulk bar) makes existing chats threads of a project; they get its setup when their process next starts, and **Ask for Summaries** has the conversation ask each one where it's up to. Chats running in a terminal are refused until closed there.
- The first time you open a project's conversation, its message box holds a draft asking Claude to recommend folders and instructions for you to confirm, and to start one thread that explores the code and proposes next steps, as Claude Code's Setup recommendations do. It is only a draft: nothing is sent until you send it.
- Projects are stored in `~/.claude/argus/projects/<id>/` (`project.json`, `instructions.md`, `memory/`, `threads/`).

### Chat widgets

![A Celsius to Fahrenheit slider widget in an Argus chat](docs/assets/widget.png)

Claude can show a small interactive widget (a slider, calculator, form or chart) as a card in the chat with its
`show_html` tool. It runs in a sandboxed frame that can't reach the chat, your files or the network: scripts can
only be inline or come from cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com or cdn.tailwindcss.com, and
images only from `data:` URLs. A widget can put text in the message box for you to send, or add to what's there, but can't send it. Links in it open in your browser, and `#id` links scroll to that part of the widget. It grows up to 600px tall, or a limit Claude sets per widget, then scrolls. **Full screen** fills the chat panel with it. Claude can redraw a widget or send it new data later, e.g. for a status card. **Show source** shows its HTML.
Claude uses a widget only when interacting with it helps; turn on `argus.chat.preferWidgets` to have it show one
whenever a visual explains something better than text, e.g. a comparison, timeline or status.

### Search

`Cmd+K` (`Ctrl+K` on Windows and Linux) in the Control Center or an Argus chat, or **Argus: Search** from anywhere,
searches every chat (title, repo and transcript, archived chats included) plus the items plugins add, such as Work
board cards. `Enter` opens the chat or the plugin's tab on that item. Elsewhere, `Cmd+K` keeps VS Code's two-key
shortcuts.

### Claude plan usage

A status bar item showing your Claude plan usage as a percentage (amber at 75%, red at 90%). It is on by default;
turn it off with `argus.usage.enabled`.

It reads the sign-in that Claude Code stores locally (`~/.claude/.credentials.json`, or the macOS keychain) and
sends it only to Anthropic's undocumented usage endpoint (`https://api.anthropic.com/api/oauth/usage`). The token
is not stored, cached or logged. Usage refreshes every `argus.usage.refreshMinutes` minutes (default 5). Check
Anthropic's terms on using your Claude subscription sign-in with third-party tools.

### Start a chat from a link

Opening `vscode://importstar.argus-control-center/new-agent?prompt=<text>&cwd=<folder>` starts a new Argus chat
with that first message, in `cwd` or the window's first folder. VS Code asks before it opens each link; don't
tick "Don't ask again", or any web page could start a chat.

## Argus Desktop

Argus also runs as a standalone desktop app for Windows, macOS and Linux, with the same board, chat and plugins plus a
small editor and terminal, without VS Code. It shares `~/.claude/argus` and the Claude Code hooks with the extension, so
both show the same sessions. Download it from the
[latest release](https://github.com/Import-Star/argus/releases/latest): a Windows installer (`.exe`), a macOS `.dmg`
(Apple silicon or Intel) or a Linux AppImage or `.deb`. It needs the same [requirements](#requirements) apart from VS
Code. It updates itself (`argus.desktop.updates.auto`) and asks before it restarts while a chat is working.

The installers are **not signed yet**, so your system warns:

- Windows SmartScreen: choose **More info**, then **Run anyway**.
- macOS (not notarised): open the app once, then go to System Settings > Privacy & Security and choose **Open Anyway**
  (on macOS 14 and earlier, right-click > **Open** also works). An unsigned Mac app also can't
  update itself; it links to the release page instead.
- Linux: `chmod +x` the AppImage before running it.

A window opens on one folder or a multi-folder workspace, like VS Code: with no folder it shows a Welcome tab with
**Open Folder...**, **Open Workspace from File...** and your recent folders and workspaces, and the folder name at the top
of the sidebar opens a menu to switch folders, add a folder to the workspace, save the workspace as a `.code-workspace`
file (VS Code's format), reveal the folder or close it (`argus.desktop.openFolderIn` chooses between this window and a
new one). The board shows the sessions of every folder in the window. **Ctrl/Cmd+P** (Go to File) searches the files of
the folders by name or path, with fuzzy matching, recent files first and `name.ts:42` to jump to a line. The **Explorer**
section of the sidebar shows the folders as a tree (lazy, live, with New File, Rename, Delete to the trash, Copy Path and
Open in Terminal in its right-click menu; `argus.desktop.explorer.exclude` hides `node_modules` and `.git` by default).
**Ctrl+`** (View > Terminal, or the status bar button) shows a terminal panel under the editor, with a list of terminals, new,
clear, kill and maximise buttons and a draggable height; Terminal > New Terminal is Ctrl+Shift+`.
**Argus Desktop: Change Theme...** colours the whole app with any of the built-in themes (`argus.desktop.theme`).

Install, update flow, data folders, settings import and troubleshooting are on the
[Argus Desktop page](https://import-star.github.io/argus/desktop).

## Plugins

A plugin adds a tab to the Control Center, chips to session cards, items to Argus search, or extra steps when a
session is archived.
Plugins are folders in `~/.claude/argus/plugins` that Argus loads on startup; nothing is installed into VS Code.

### Installing one

Open the **Plugins** tab in the Control Center (**Argus: Browse Plugins**). It lists the plugins in the
marketplace file (`argus.plugins.marketplaceUrl`, by default `plugins/marketplace.json` in the Argus repo) next to
the ones you have. **Install** downloads the plugin's built archive, checks it against the sha256 in the marketplace
file, unpacks it into `~/.claude/argus/plugins/<id>` and reloads plugins. **Update** shows when the marketplace has a
newer version, and the tab's badge counts them. **Uninstall** deletes the folder. Argus only updates or removes
folders it installed; a plugin you cloned or symlinked in is listed but left alone.

Clicking **Install** counts as trusting the plugin, so Argus doesn't ask again. A plugin runs with the same access to
your machine that Argus has, so install only plugins you trust.

### Installing one by hand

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

### Configuring one

Plugin settings live under one key, keyed by plugin id, and work at user or workspace level:

```json
"argus.plugins.config": {
  "my-plugin": { "someSetting": "value" }
}
```

A plugin's manifest sets its defaults and its README should list its keys. `argus.plugins.paths` loads extra plugin folders from anywhere on disk,
which is how you run one straight from a checkout.

### Writing one

See [DEVELOPING.md](DEVELOPING.md#writing-a-plugin) for the API, the manifest and a worked example.

## Requirements

- VS Code 1.90 or newer.
- [Claude Code](https://code.claude.com/docs/en/setup) installed and signed in, so `claude` runs. Argus offers to
  install it if it's missing (**Argus: Install or Update Claude Code**).
  Argus chat runs it through the Agent SDK. Argus also reads the session registry Claude Code keeps at
  `~/.claude/sessions/<pid>.json`, which is not a documented public API and may change. The Claude Code VS Code
  extension isn't needed.
- [Node.js](https://nodejs.org) 24 or newer. The session tracker hook is a TypeScript file that Node runs
  natively.
- Optional: `git`, for worktrees and diff review.
- Optional: the [GitHub CLI](https://cli.github.com) (`gh`), signed in, for PR status and PR diffs.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `argus.sessions.scope` | `window` | `window` shows this window's sessions, including other folders of the same git repo; `folder` shows only sessions inside this window's folders (set it in Workspace settings for a per-window choice); `all` shows every session on this machine. |
| `argus.sessions.prRefreshMinutes` | `1` | How often PR states refresh in the background, for session cards. Merged PRs and PRs in archived sessions are skipped. |
| `argus.sessions.retentionDays` | `30` | Archived sessions that are no longer open have their record files deleted this many days after they were archived. Sessions that aren't archived are kept. |
| `argus.keepAwake.mode` | `off` | `on` keeps this machine from sleeping until you turn it off; `auto` only while a session in this window is working or scheduled, and for 2 minutes after. When it isn't `off`, an **Awake** button in the chat header switches it; **Argus: Keep Machine Awake…** does too. A **☕ Awake** status bar item shows while it's holding. Closing the lid still sleeps the machine. Replaces `argus.keepAwake.whileAgentsRun` (`true` there still means `auto` until you pick a mode). |
| `argus.keepAwake.keepScreenOn` | `true` | Keep the screen on as well. Windows laptops with Modern Standby sleep once the screen turns off, so leave this on there. |
| `argus.notifications` | `all` | Show notifications when a session needs attention: `all` (permission, question or finished), `input` (permission and questions only), or `off`. |
| `argus.prs.cacheSeconds` | `300` | How long a fetched PR state is reused before `gh` is called again. |
| `argus.diffReview.baseRef` | `""` | Base to diff against. Empty uses `origin/HEAD`, then `origin/main`, `origin/master`, `main`, `master`. |
| `argus.diffReview.contextLines` | `3` | Unchanged lines shown around each change. |
| `argus.whatsNew.showOnUpdate` | `true` | Open **What's New** once after Argus updates. |
| `argus.usage.enabled` | `true` | Show Claude plan usage in the status bar. Turn off to stop reading the Claude Code sign-in. |
| `argus.telemetry.enabled` | `true` | Send anonymous usage counts (see [What Argus reads and writes](#what-argus-reads-and-writes)). Off, or VS Code's `telemetry.telemetryLevel` set to `off`, sends nothing. |
| `argus.usage.refreshMinutes` | `5` | How often Claude plan usage refreshes in the background. |
| `argus.chat.claudePath` | `""` | Path to the `claude` executable the chat runs. Empty: `claude` on your PATH, then `~/.local/bin`, then Homebrew's folders. On Windows, `claude.exe`: a `.cmd` can't be started. |
| `argus.docker.wslDistro` | `""` | Windows only: the WSL distro whose Docker Engine runs your Compose projects, when Docker isn't on the Windows PATH. |
| `argus.chat.askForFolder` | `false` | In a window with several workspace folders, ask which folder each new chat starts in. Off: the first folder. |
| `argus.chat.textOnlyDefault` | `false` | Open chats in Text only view (tool calls hidden). Each chat remembers its own toggle. |
| `argus.chat.showTurnUsage` | `true` | End each chat reply with its turn's token counts and cost. Off hides that line in every chat. |
| `argus.chat.hiddenModels` | `[]` | Models to leave out of the chat's model picker, by name (`Haiku 4.5`) or id. A chat's current model stays listed. |
| `argus.chat.backgroundIdleMinutes` | `60` | How long a chat with no open tab keeps its Claude process after it goes idle. `0` stops it when its turn ends. |
| `argus.chat.prActivity` | `false` | Send new PR comments and new merge conflicts to the Argus chat that opened or linked the PR, reopening it if it was closed. |
| `argus.plugins.marketplaceUrl` | `https://raw.githubusercontent.com/Import-Star/argus/main/plugins/marketplace.json` | The marketplace file the Plugins tab reads. |
| `argus.plugins.config` | `{}` | Settings for locally installed plugins, keyed by plugin id. See [Plugins](#plugins). |
| `argus.plugins.paths` | `[]` | Extra plugin folders to load, on top of everything in `~/.claude/argus/plugins`. |

## Commands

- **Argus: Open Control Center** (`argus.openControlCenter`)
- **Argus: Settings** (`argus.openSettings`)
- **Argus: Search** (`argus.search`)
- **Argus: Welcome** (`argus.welcome`)
- **Argus: What's New** (`argus.whatsNew`)
- **Argus: Sessions Needing You** (`argus.sessions.showAttention`)
- **Argus: Set Up Session Tracking** (`argus.sessions.installHooks`)
- **Argus: Import Existing Claude Chats** (`argus.sessions.importChats`)
- **Argus: Remove Session Tracking** (`argus.sessions.removeHooks`)
- **Argus: New Chat** (`argus.chat.new`)
- **Argus: New Project** (`argus.projects.new`)
- **Argus: New Chat in Project** (`argus.projects.newChat`)
- **Argus: Open Project Conversation** (`argus.projects.openConversation`)
- **Argus: Edit Project Instructions** (`argus.projects.editInstructions`)
- **Argus: Move Chats to Project…** (`argus.projects.moveToProject`)
- **Argus: Install or Update Claude Code** (`argus.chat.installClaude`)
- **Argus: Sign In to Claude** (`argus.chat.signIn`)
- **Argus: Keep Machine Awake…** (`argus.keepAwake.choose`)
- **Argus: Open Chats Side by Side** (`argus.chat.openGrid`)
- **Argus: Show Claude Plan Usage** (`argus.usage.show`)
- **Argus: Refresh Claude Plan Usage** (`argus.usage.refresh`)
- **Argus: Browse Plugins** (`argus.plugins.browse`)
- **Argus: Reload Plugins** (`argus.plugins.reload`)
- **Argus: Run Plugin Command** (`argus.plugins.runCommand`)
- **Argus: Open Plugins Folder** (`argus.plugins.openFolder`)
- **Argus: Reset Plugin Trust** (`argus.plugins.resetTrust`)

The Sessions view also has toolbar and per-card commands (new chat, refresh, open, rename, mark read,
archive/unarchive, open worktree in a new window) on its icons and context menu.

## What Argus reads and writes

Argus keeps your work on this machine. Release builds send anonymous usage counts to Import Star's PostHog (EU cloud), so we can see how many people use Argus and which commands they run: an event once a day that Argus is in use, one when it is installed or updated, and one each time you run an Argus command, with that command's name. Each event carries the Argus, editor and OS versions, whether you work locally or remotely, and VS Code's random machine ID; PostHog discards your IP address and keeps no profile for you. Never file names, paths, prompts, code or session content. Nothing is sent when VS Code's `telemetry.telemetryLevel` is `off` or `argus.telemetry.enabled` is off, and a build from source never sends anything.

| Path | Purpose |
| --- | --- |
| `~/.claude/settings.json` | "Set Up Session Tracking" adds hook entries; "Remove Session Tracking" removes them. A `.bak` copy is written first. |
| `~/.claude/argus/session-tracker.ts` | The hook script, copied out of the extension so updates never break the path in settings. Argus replaces it with its own version on startup once tracking is set up, unless a newer Argus wrote it (`~/.claude/argus/package.json` records the version). |
| `~/.claude/argus/plugins/` | Plugin folders, loaded on startup. Argus also writes `argus.d.ts` and `argus-webview.d.ts` here for plugin authors. |
| `~/.claude/argus/sessions/<id>.json` | One record per session, written by the hook on SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PermissionRequest, Notification, Stop, SubagentStart, SubagentStop and SessionEnd. It holds prompt snippets, the last assistant message and any pending tool command in plain text. Deleted `argus.sessions.retentionDays` days after the session is archived, once it is closed; kept while it isn't archived. |
| `~/.claude/argus/sessions/<id>.prs` | The URLs of PRs that a session's sub-agents and workflow agents opened, one per line. The board shows them on the session's card. Deleted with the record. |
| `~/.claude/argus/sessions/<id>.pr-branches` | The folder and branch of each `gh pr create` whose output had no PR URL (e.g. piped through `tail`), one JSON line each. Argus looks the PR up with `gh pr list` and adds it to `<id>.prs`. Deleted with the record. |
| `~/.claude/argus/prs.json` | The last synced state of each linked PR, so cards show it on startup before the first `gh` lookup finishes. |
| `~/.claude/argus/projects/<id>/` | One folder per project: `project.json` (name, goal, folders, models, effort, permission mode, paused), `instructions.md`, `memory/` (notes Claude writes for the project) and `threads/<sessionId>.json` (which chats belong to it, with each chat's title, folder, model, effort, whether the project conversation started it and whether it was moved in). Instructions and notes are sent to Claude in the system prompt of the project's chats. |
| `~/.claude/argus/chat.sock` | Local socket the chat background process listens on (macOS and Linux). Windows uses a named pipe instead. |
| `~/.claude/argus/chat-daemon.json` | Random token that windows send to connect to the chat background process. Readable only by your user. |
| `~/.claude/argus/chat-daemon.log` | Log of the chat background process. |
| `~/.claude/argus/pr-activity.json` | With `argus.chat.prActivity` on: the ids of the PR comments each chat was already sent and whether its PR was conflicting, so a sync or reload doesn't send them again. Entries no sync has used for 30 days are dropped. |
| `~/.claude/argus/chat-daemon-newest.json` | Path of the newest chat background process script that has run, so a window on an older Argus version starts that one. |
| `~/.claude/sessions/<pid>.json` | Claude Code's own registry of open sessions (read only). |
| `~/.claude/projects/**/*.jsonl` | Claude Code's session and sub-agent transcripts (read only), for token use and search. Only new lines are read, kept in memory and never written anywhere. |
| `~/.claude/projects/**/subagents/agent-*.meta.json` | Claude Code's note on each sub-agent (read only): its description, type, model, worktree and branch, and whether it has finished. Read for open sessions, to show their background agents. |
| `~/.claude/.credentials.json` | Claude Code sign-in (read only, while `argus.usage.enabled` is on, which is the default). Sent only to the Anthropic usage endpoint. |

Network use: the usage counts above, sent to `eu.i.posthog.com` about once a minute while there are any; Argus Desktop (not the extension) asks the GitHub releases of Import-Star/argus for a newer version a minute after it starts and every 4 hours (`argus.desktop.updates.auto`), and downloads it from there; `gh` calls to GitHub for PR state, PR diffs, the PR of a branch whose `gh pr create` output had no URL and, with `argus.chat.prActivity` on, the recent comments of open PRs that changed since the last sync, using your existing `gh` login, and the Claude plan
usage call above, and a request to `downloads.claude.ai` for the newest Claude Code version at startup and every 4
hours. **Install or Update Claude Code** runs Anthropic's installer (claude.ai) and `claude update` in a terminal you can see, when you ask. Argus chat talks to its background process over a local socket, which makes no network calls. Signing in to Claude opens claude.ai in your browser; Claude Code, not Argus, exchanges the result for a sign-in. A chat widget may load scripts from cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com or cdn.tailwindcss.com. The **Plugins** tab fetches the marketplace file (`argus.plugins.marketplaceUrl`, raw.githubusercontent.com by default) when you open it or click **Check for updates**, and downloads a plugin's archive from the URL in that file (GitHub releases for ours) when you install or update it. A plugin may make its own network calls; see its README.

## Troubleshooting

- **No sessions appear**: run **Argus: Set Up Session Tracking**, check that `node --version` is 24 or newer in a
  terminal, then start a new Claude Code session.
- **Argus says session tracking needs updating**: click **Set Up Session Tracking** in the warning. Argus updates
  the hook script on its own after an upgrade, but a new hook event or a Node that moved needs `settings.json`
  changed, so it asks first.
- **Sessions stop updating after a Claude Code update**: Argus depends on Claude Code's session registry file,
  which is not a stable public API. If it changes shape, session detection can break until Argus is updated.
- **Chat says Claude Code isn't installed**: click **Install Claude Code**, or run **Argus: Install or Update Claude Code**.
  If `claude --version` already works in a terminal, set `argus.chat.claudePath` to its path.
- **Chat says you need to sign in**: click **Sign In** in the warning or run **Argus: Sign In to Claude**. For Console
  billing or a cloud provider, run `claude /login` in a terminal.
- **PR status fails**: run `gh auth status`. If `gh` is installed but not found, make sure it is on the PATH VS
  Code was launched with.

## Uninstalling

Uninstalling the extension removes the hook entries from `~/.claude/settings.json` automatically, the same as
running **Argus: Remove Session Tracking** first. Your session records under `~/.claude/argus/sessions` are kept.
If another Argus app is still installed (for example in Cursor, or the desktop app), the hook entries stay, because it
uses them too; they go when the last one is uninstalled. Each app records itself in `~/.claude/argus/hosts`.

## License

MIT.
