# Changelog

First public release.

## 0.32.0

### Highlights

- **Scroll back past a compaction.** Scroll up past the line that marks where Claude Code compacted a chat, or click
  **Show earlier messages**, to read the older messages, back through each compaction.

  ![A chat showing messages from before and after the Conversation compacted line](media/whats-new/0.32.0-earlier-messages.png)

- **See which project thread is waiting on you.** When a thread needs you, its project's card names the thread, what it
  waits on and for how long. The status bar and badges now count each project once.

  ![A project's card under Needs you, naming the thread that waits on a permission and two more](media/whats-new/0.32.0-waiting-thread.png)

### Changes

- Read the messages from before a compaction: scroll up past the line that marks it, or click **Show earlier messages**, and the chat loads them from the saved conversation, back through each compaction. The line shows the time and the size of the conversation before it, and looks the same after a reload.
- Stop showing Claude Code's compaction summary as a message you sent when a compacted chat is reopened.
- Stop offering **Rewind to here** and **Fork from here** on messages from before the last compaction, where they failed with an error.
- Open long chats faster, without holding up the other running chats while the saved conversation is read.
- Plugins can claim sessions for their own tab with `registerSessionClaims`. The Sessions board and the sidebar leave claimed sessions out, as they do a project's threads; they still count toward Needs you and show in search.
- Plugins can read the models Argus chats offer in their model picker with `argus.models`, to offer the same choice when they start chats.
- Fix a project thread losing the title `start_thread` gave it to one Claude Code generated.
- Fix the status bar item, sidebar badge and Sessions tab badge counting every project thread, including finished ones you haven't opened. A project now counts once, when its conversation or one of its threads waits on you, and the status bar's "oldest" shows the longest wait.
- The sidebar lists a project as its conversation only, like the Sessions board; its threads are in the conversation's Overview pane.
- An archived project conversation shows under **Needs you** while one of its threads waits on a permission prompt, a question or an interrupted turn, then goes back to **Archived**.
- A project conversation in **Needs you** because of its threads now shows the thread that has waited longest on its board card, in the sidebar and in the status bar picker: its name, state and wait, and how many others wait, such as `+2 more`.
- Remove the line of counts above the Sessions board. Each column heading already shows how many sessions it holds.
- Fix a project thread reporting "Session renamed to: ..." to the project conversation instead of its reply, and `list_threads` showing that as its last message. Argus now names the Claude Code session without sending `/rename` as a message.
- Fix a project thread never sending its report when a message reached it while it was working and its turn ended with that message answered.
- Fix chat replies turning tabs into spaces in code blocks inside lists, and showing a table as plain text when its divider row has tabs.

## 0.31.0

### Highlights

- **Answer a thread's prompts from the project conversation.** When a project thread waits on a permission prompt,
  a question or a plan approval, the conversation shows it as a card with the same buttons and **Open thread**.
  Answer it in either place and it clears in both.

  ![A thread's Run a command? card in the project conversation, with Allow once, Always allow and Deny](media/whats-new/0.31.0-thread-prompts.png)

- **Chats hear about new comments on their PRs.** Turn on `argus.chat.prActivity` and Argus sends new PR comments
  and merge conflicts to the chat that opened or linked the PR, so it can act on them.
- **Old sessions stay unless you archive them.** `argus.sessions.retentionDays` now only deletes archived sessions,
  counting from when you archived them.

### Changes

- Add `argus.chat.prActivity` (off by default): when a PR sync finds new comments or a new merge conflict on an open PR, Argus sends them to the Argus chat that opened or linked the PR, reopening it in the background if it was closed. Comments from bots and your own `gh` account are left out, comment text is marked as untrusted, and a chat that bypasses permission prompts gets only the number of new comments and their links. Each event is sent once.
- A project thread waiting on a permission prompt, question or plan approval now shows it as a card in the project conversation, with the same buttons as the thread and **Open thread**. Only your click answers it, and answering in either place clears it in both. No notification pops up for it while the conversation is on screen.
- Stop listing every finished project thread you haven't opened under **Waiting on you** in the project sidebar and Overview. Only threads waiting on a permission, a question or an interrupted turn go there now; a finished one shows under Ready for review, Idle or Resolved, as its report already went to the project conversation.
- `argus.sessions.retentionDays` now only deletes archived sessions, counting from when they were archived. Closed sessions that aren't archived stay on the board however old they are.
- Mermaid diagrams in chat replies are drawn with Mermaid 13, which uses new colours and the Arimo font (Arial when Arimo isn't installed).

## 0.30.0

### Highlights

- **The project conversation can set up the project for you.** It can add folders and replace the project's
  instructions, and shows each change in a Setup recommendations card: untick what you don't want, then press
  **Update setup**.

  ![The Setup recommendations card with two folders and new instructions to confirm](media/whats-new/0.30.0-setup-recommendations.png)

### Changes

- The project conversation can add folders to the project and replace its instructions with a new `update_setup` tool. Each call shows a Setup recommendations card where you untick what you don't want and press Update setup, in every permission mode.
- Fix a second line showing inside the chat input box while it has focus.
- Fix Argus chat restarting over and over, dropping every chat, when VS Code and the Argus desktop app have different versions of Argus open at once. The older one now starts the newer chat background process and asks for a reload.
- Fix new chats always starting at the top-level effort from Claude Code's settings (e.g. xhigh). They now use the effort saved for that model, or let Claude Code pick when the model has none saved.

## 0.29.0

### Highlights

- **Argus follows your theme, high contrast and reduce motion.** The Control Center and Argus chat take their
  accent, button and focus colours from your VS Code theme, add borders in high contrast themes, and stop
  animating when `workbench.reduceMotion` is on.

  ![Two Sessions board cards with borders in a high contrast dark theme](media/whats-new/0.29.0-high-contrast.png)

- **Move existing chats into a project.** Select chats on the Sessions board and press **Move to project…**, or run
  **Argus: Move Chats to Project…**, and they become threads of the project, with its setup from their next start.
  **Ask for Summaries** then has the project conversation ask each one where it's up to.

  ![The Sessions board's bulk bar with Move to project… next to Archive](media/whats-new/0.29.0-move-to-project.png)

- **Argus chat works with a screen reader.** When Claude finishes a reply, the chat reads out its start, or that
  Claude needs your permission. The status bar items have spoken labels, and the working line says "Working"
  instead of changing verbs.
- **Argus now sends anonymous usage counts.** Release builds tell us how many people use Argus and which of its
  commands they run, never file names, paths, prompts or code. Turn `argus.telemetry.enabled` off, or set VS Code's
  `telemetry.telemetryLevel` to `off`, and nothing is sent.

### Changes

- Argus now follows VS Code's accessibility settings: its webviews use your theme's accent, button and focus colours instead of a fixed orange, add borders in high contrast themes, and stop animating when `workbench.reduceMotion` is on.
- With a screen reader, Argus chat reads out the start of each reply when Claude finishes, or that Claude needs your permission. The status bar items have spoken labels, and Tab stays inside the chat and plugin search box while it's open. With a screen reader on, the working line says "Working" instead of changing verbs.
- A new project conversation's starter draft now asks Claude to recommend folders and instructions for you to confirm and to start one thread that explores the code, as Claude Code's Setup recommendations do.
- Show a notice in the Sessions tab while an Argus update waits for every chat to be idle, or while Argus chat can't start until the older background process stops, with **Restart Chats Now** to switch at once.
- Fix a chat showing as ended when a newer background process sends it an event this window doesn't know.
- **Argus: Move Chats to Project…** makes chats that started before a project its threads, from the command palette, a session's right-click menu or the Sessions board's bulk bar. Moved chats get the project setup when their process next starts, and **Ask for Summaries** has the project conversation ask each one where it's up to.
- **Argus: New Project** now lists the window's workspace folders, ticked, as the project's folders.
- Release builds now send anonymous usage counts to PostHog: once a day that Argus is in use, installs and updates, and the name of each Argus command you run. Never file names, paths, prompts or code. Turn it off with `argus.telemetry.enabled` or VS Code's `telemetry.telemetryLevel`; a build from source sends nothing.

## 0.28.0

### Highlights

- **Chat code in your editor theme's colours.** Code blocks, edit cards and the Review pane in Argus chat now use
  your editor theme's syntax colours, including `editor.tokenColorCustomizations`, and change when you switch theme.

  ![A diff and a code block in Argus chat in a dark theme's colours](media/whats-new/0.28.0-theme-colors.png)

- **Projects open as their conversation (alpha).** The Overview pane beside a project's conversation now holds its
  threads, context and settings. Press a thread to open it next to the conversation in the same tab and reply there.

  ![A project conversation with a thread open beside it and the Overview pane's Threads tab](media/whats-new/0.28.0-projects.png)

### Changes

- Colour code in Argus chat with your editor theme's syntax colours, including `editor.tokenColorCustomizations`, instead of always using Dark+ or Light+.
- Fix un-highlighted text in chat code blocks being almost invisible on light and high-contrast light themes.
- Show a Skill row in the chat as `Skill (/skill-name)`, the way you would type it, instead of `Skill skill-name`.
- Add `argus.chat.showTurnUsage` to hide the token and cost line at the end of each Argus chat reply. It's on by default.
- A project opens as its conversation: the chat's header has a project picker, and the Overview pane beside it gains a **Settings** tab with the project's name, goal, models, folders, Pause, Archive and Delete.
- A project thread opens beside its conversation in the same tab, with its own message box, so the conversation stays on screen. Press its row again to close it, or move it to its own tab.
- The Control Center's Projects tab is now a short list of projects with a count of each one's threads by state; its thread lists and settings form moved to the conversation's Overview pane.
- Link a PR to its session card when the `gh pr create` output was cut before the URL, e.g. piped through `tail -1`. Argus notes the branch and looks the PR up with `gh pr list`.
- Link PRs opened with `gh pr create` from the PowerShell tool, not only from Bash. Argus asks you to run **Argus: Set Up Session Tracking** again, which changes the PostToolUse hook in `~/.claude/settings.json` to match `Bash|PowerShell`.
- `message_thread` resumes a closed thread in the folder it started in, even after that folder is removed from the project.
- A thread that starts a Workflow or other background task reports when the turn that reads its result ends, not the moment the task finishes with its earlier "started" message.
- A project's card on the Sessions board no longer stays in Needs you because a finished thread is unread; only a thread waiting on a prompt, question or plan puts it there.

## 0.27.1

- Show the skill name on a Skill tool card in the chat, e.g. **Skill** `review-pr`.

## 0.27.0

### Highlights

- **See background agents while they work.** The chat's Details pane lists each background agent with its worktree
  branch, run time and the commands it started, and **Report** shows what a finished agent handed back. Board cards
  show a badge for each running one.

  ![The Background section of the Details pane with running and finished agents](media/whats-new/0.27.0-background-agents.png)

### Changes

- Show a session's background agents while they work, including while one waits on commands of its own and after a chat reloads. The chat's Details pane lists each with its worktree branch, run time and the commands it started, and **Report** shows the report a finished agent handed back. Board cards show a badge for each running background agent with how long it has run.

## 0.26.0

### Highlights

- **Projects (alpha).** Turn on `argus.projects.enabled` to group chats under a project with a shared goal,
  instructions, notes and folders. A project conversation starts threads for you, hears back when each one finishes,
  and can give each thread its own git worktree.

  ![The Projects tab with a project's actions and a thread ready for review](media/whats-new/0.26.0-projects.png)

- **Ask Claude for more widgets.** Turn on `argus.chat.preferWidgets` and Claude shows a widget for comparisons,
  timelines, status and step-by-step flows, not only for things you interact with.

### Changes

- Add `argus.chat.preferWidgets`: when on, Claude shows a widget whenever a visual explains something better than text, not only for things you interact with.
- Add projects: **Argus: New Project**, **New Chat in Project** and **Edit Project Instructions** start chats that share a goal, instructions, shared notes and folders. Argus chats now need a restart of the chat background process once after updating (the protocol changed), which the existing "Restart Now" prompt covers.
- Notes in a project's `memory` folder are written without asking, unless the path goes through a symlink out of the folder. A fork of a project chat stays in the project.
- Side questions (`/btw`) in a chat can now read the chat's extra folders, including a project's other folders and notes folder, and `/add-dir` folders.
- A project chat whose first folder is missing now shows a warning naming it instead of failing with a misleading binary error.
- Add a Projects tab to the Control Center: pick a project to see its chats grouped as Ready for review, Waiting on you, Working, Idle and Resolved, start a chat, edit its instructions, open its notes and change its name, goal, folders and models. Chats in a project now show a project label on their Sessions board card.
- Add **Argus: Open Project Conversation**: a chat for a project with `start_thread`, `list_threads` and `message_thread` tools, run without asking. It starts chats in the project's folders from Argus's background process, so they keep running when the window closes.
  A thread keeps the model and effort it started with when resumed (the project's thread model and effort for chats started from the Projects tab or forked), and its title becomes its Claude Code name.
  `list_threads` shows a thread's current title and its last message, and a thread's file keeps the model, effort and title you change in the chat. A thread nobody has opened that is waiting on an approval, with no message queued and no background task, no longer holds back an Argus update; `message_thread` or opening it resumes it. `message_thread` says when it only queued the message.
- A project thread now reports back: when a turn the project conversation started ends or fails with no background task running, Argus sends the thread's last message to the conversation, even with no window open (it reopens the conversation in the background). Turns you type into a thread yourself don't report. The transcript shows a report as one line. A report carries the thread's own permission mode; a bypass conversation gets a fixed note instead of a prompting thread's text. A thread you stop reports that it was stopped. A report waits for the turn that handles a finished background task. A conversation reopened in the background keeps the model, effort, permission mode and folders it had until Argus's background process restarts. A failed turn's report carries the error and the thread's last message. A thread that crashes during a background task, restarts for a Chrome or folder change, or has a message folded into a running turn still reports, and the bypass note no longer takes shell output you were holding.
- The project conversation's Overview pane lists its threads by state; press one to open it. The Sessions board gets **by project** (`p`) beside **by repo**, splitting the columns into one row per project.
- A saved **by project** grouping no longer leaves the board in a single "No project" lane once no card is in a project.
- Add **Worktree per thread** to a project's Settings. When on, `start_thread` creates a git worktree for the thread on a new `argus/<title>` branch under `<folder>/.claude/worktrees/` and starts the thread there; `.claude/worktrees/` is added to the repo's `info/exclude`, a thread that fails to open removes its worktree and branch, and a folder that isn't the top level of a git repo reports an error and starts nothing.
- Threads started at the same time with the same title (including from two folders that are the same repo, such as a symlink) each get their own worktree (`fix-it`, `fix-it-2`) instead of the second one failing.
- The project conversation is now told how to coordinate (one thread per unrelated task, follow-ups to the thread that owns the work, tell you which thread got what, keep to your limits and save your preferences to the project notes), and project threads are told to end each turn with a short report, stop and say what is missing, and work on a new branch.
- A project's Settings now have a **Thread permission mode** dropdown (`threadPermissionMode`) for threads the conversation starts and **New Chat in Project**, and **Thread effort** is a dropdown instead of a text box. **Your default** still lets threads edit and run commands without asking.
- A thread idle for more than a week now shows under **Resolved** in the Projects tab until it has new activity.
- Add **Pause** to the Projects tab: a paused project can't start or message threads, refuses new chats, interrupts working threads and holds back reports until you resume it.
- Add **Delete** to the Projects tab: after a confirmation it removes the project's folder; its chats stay as ordinary chats.
- The first time you open a project's conversation, its message box holds a draft asking Claude to propose the first threads. Nothing is sent until you send it.
- Picking a project in the Projects tab, or clicking the project label on a Sessions board card, now opens the project conversation, with its threads listed in the Overview pane beside it. **Open project conversation** is the tab's main button.
- The project conversation now has an **Overview** pane beside it with **Threads** (every thread grouped by state, with its state line, folder, PRs and age; press one to open it, **resolve** or **unarchive** in place), **Context** (goal, folders, instructions with their character count out of 16,000, and the notes; press a file to open it) and **Details**. It replaces the Threads section of the Details pane, which was capped at 30.
- Projects are alpha and off by default: turn them on with the new `argus.projects.enabled` setting.
- The Sessions board shows a project as its conversation only, under Needs you or Working when any of its threads is.

## 0.25.0

### Highlights

- **Needs you puts the most urgent card first.** A tool waiting for approval comes first, then a question, then an
  interrupted session, then a finished turn that wrote a file or opened a PR, then a finished turn that only replied
  in text.

  ![The Needs you column: two approvals, a question, then two finished replies](media/whats-new/0.25.0-needs-you.png)

- **Mark read and archive without hovering.** Every board card shows **archive**, and **mark read** when it has a
  finished reply you haven't read. Click anywhere else on a card to open its chat.
- **Widgets that update and go full screen.** Claude can redraw a widget it showed earlier or send it new data, and
  you can open a widget full screen from its card.

### Changes

- Order **Needs you** by what each card needs: a tool waiting for approval, then a question, then an interrupted session, then a finished turn that wrote a file or opened a PR, then a finished turn that only replied in text.
- Show **mark read** and **archive** on every board card without hovering, and drop the **open** and **Open chat** buttons: click a card to open its chat.
- The board's **Always allow** button now shows the rule it will save.
- Widgets in Argus chat can link to their own sections with `#id` links, and Claude can let a long widget grow taller than 600px before it scrolls.
- Open a widget full screen from its card.
- Claude can update a widget it showed earlier, either redrawing it in place or sending it data (`update_html`), e.g. for a status card.

## 0.24.0

### Highlights

- **Install plugins from the Plugins tab.** Browse a marketplace in the Control Center and install, update or
  uninstall a plugin with one click. Argus checks each download against its sha256.

  ![The Plugins tab with the Memory plugin ready to update](media/whats-new/0.24.0-plugins.png)

- **Edit Claude's memory with the Memory plugin.** Browse, edit and delete Claude Code's auto memory for each
  project, and see problems in its `MEMORY.md` index.
- **Sign in to Claude without a terminal.** When Claude Code's sign-in expires, click **Sign in to Claude** in the
  chat header and Argus opens the claude.ai sign-in page, then picks up the new sign-in by itself.

  ![The Sign in to Claude chip in the chat header](media/whats-new/0.24.0-sign-in.png)

- **PRs that sub-agents open show on the session card.** A PR a sub-agent or workflow agent opens with
  `gh pr create` appears on its parent session's card without linking it by hand.

### Changes

- Sign in to Claude from Argus when Claude Code isn't signed in or its sign-in expires: a **Sign In** prompt, a **Sign in to Claude** chip in the chat header, `/login` and **Argus: Sign In to Claude** open the claude.ai sign-in page and pick the new sign-in up without a terminal. Idle chats then restart so the model picker lists your account's models.
- Add a **Plugins** tab to the Control Center (**Argus: Browse Plugins**) that installs, updates and uninstalls plugins from a marketplace file (`argus.plugins.marketplaceUrl`), checking each download against its sha256.
- Add the official **Memory** plugin: browse, edit and delete Claude Code's auto memory for each project, and see problems in its `MEMORY.md` index.
- Show a closed draft pull request as closed instead of draft on its session card.
- Show PRs that a session's sub-agents and workflow agents open with `gh pr create` on the session's card, without linking them by hand.

## 0.23.0

### Highlights

- **Restart a chat with `/restart`.** It starts a fresh Claude process on the same session, so MCP config changes
  and a newly installed Claude Code version take effect without losing the conversation.
- **Choose the model and effort for a new agent.** Ask Claude for "another argus agent with sonnet on low effort"
  and the agent it starts uses them.
- **Earlier highlights stay in What's New.** The highlights and screenshots of the two releases before the new one
  stay below its notes, so a fix-only update doesn't hide them.

### Changes

- `/restart` in a chat restarts its Claude process on the same session, to pick up MCP config changes or a newly installed Claude Code version.
- Claude can pick the model and effort level when it starts another Argus agent, e.g. "create another argus agent with sonnet on low effort and ...".
- **What's New** keeps the highlights of the two releases before, with their screenshots, below the new version's notes instead of folding them into a text list.
- Keep the diff on screen when reloading it fails (for example a GitHub timeout), with a bar saying it couldn't refresh.
- Share PR lookups between VS Code windows: a window skips PRs another window looked up in the last minute, so GitHub is polled once per minute instead of once per window.
- Fix a worktree not showing on its session card when the command set its folder in a variable or `cd` ended by `;`, e.g. `WT=/tmp/wt; git worktree add $WT/x`.

## 0.22.0

### Highlights

- **Catch up on every release you missed.** After an update, What's New shows the highlights and changes of every
  release since the version you had, each under its own version.
- **Better on Windows.** Your main checkout no longer shows as a worktree, Argus chats see the MCP servers and trust
  you set up in a terminal, `!` commands run in Git Bash, and `argus.docker.wslDistro` shows Docker Compose projects
  running inside WSL.

### Changes

- After an update, **What's New** shows every release since the version you had, not only the newest, with each release's changes under its version.
- Fix a session's main checkout showing as a worktree on Windows, sometimes twice, when the session's folder was spelt in a different case than on disk (VS Code passes `c:\...`, git prints `C:/...`). Cards also drop such entries, and second spellings of one worktree, from existing sessions.
- Fix Argus chats on Windows missing the MCP servers and folder trust set up from a terminal: chats now start in `C:\...` rather than VS Code's `c:\...`, the spelling Claude Code keeps those settings under.
- Fix `!` commands running in cmd.exe on Windows: they run in Git Bash, as in Claude Code. Path completion takes `\` too.
- Fix deleting a worktree on Windows leaving its folder behind when a process still had a file in it: Argus finishes the delete once the folder is free, or says which folder to delete.
- Fix renaming a card and saving the PR cache failing on Windows while a hook had the file open.
- Fix a `.cmd` in `argus.chat.claudePath` stopping the chat from starting on Windows: Argus looks for `claude.exe` instead.
- Add `argus.docker.wslDistro`, so Docker Compose projects show and clean up on Windows when Docker Engine runs inside WSL.
- Fix more Windows path handling: a card's activity line shows a file relative to the session's folder, `!` command history is shared between the `c:\...` and `C:\...` spellings of a folder, a Docker Compose project matches its session whatever the folder's spelling, the chat shows file and worktree names without their folders, review comments and diff lines no longer keep CRLF line ends, and the session scope works for a workspace folder at a drive root.
- Fix a session in a folder under `.claude` (other than `.claude/worktrees`) showing as a worktree, and a session in a worktree's subfolder showing the subfolder as the worktree's name.

## 0.21.1

- Links in chat widgets now use your theme's link colour and open in your browser instead of inside the widget. A
  widget can also add text to your message box with `argus.send(text, { append: true })` instead of replacing it.

## 0.21.0

### Highlights

- **Interactive widgets in chat.** Claude can show a small HTML/JS widget, such as a slider, calculator or chart, as
  a card in an Argus chat. It runs in a sandboxed frame, and a button in it can put text in your message box.

  ![A Celsius to Fahrenheit slider widget in an Argus chat](media/whats-new/0.21.0-widget.png)

### Changes

- Claude can show an interactive HTML/JS widget as a card in an Argus chat with its `show_html` tool. It runs in a sandboxed frame with no network access, and `argus.send(text)` puts text in your message box. **Show source** shows its HTML.
- Fix the copy and fork buttons on Claude's replies in chat covering the reply's first line or the top of your next message. They now sit at the top right of the reply, above its text, and the buttons on your messages sit above the bubble instead of on its border.
- Fix the chat showing Claude as idle while it works on a message sent with **Send now**.

## 0.20.1

- Fix PR chips not updating once many PRs are linked: when GitHub times out on a batch of PRs, Argus retries in smaller batches.
- Refreshing PRs skips merged PRs and PRs in archived sessions. Closed PRs are still checked, since they can be reopened.

## 0.20.0

### Highlights

- **Search everything with `Cmd+K`.** Press `Cmd+K` (`Ctrl+K`) in the Control Center or an Argus chat to find
  any chat by its title or what was said in it, plus items from your plugins, and jump straight to it.

  ![Search results grouped into chats, work board items and GitHub Actions](media/whats-new/0.20.0-search.png)

- **See and clean up each session's Docker Compose projects.** The sidebar and the chat's Details pane show which
  Compose projects a session started and whether they're running. Archiving the session offers to remove them.

  ![Two Compose projects in the Details pane, one running and one stopped](media/whats-new/0.20.0-compose.png)

### Changes

- Search every chat and plugin item with `Cmd+K` (`Ctrl+K`) in the Control Center or an Argus chat, or **Argus: Search**. Plugins add their own items with `registerSearchSource`.
- The sidebar and the chat's Details pane list each session's Docker Compose projects, with a green light when one is running, and archiving a session offers to remove them with their volumes.
- Fix an Argus chat that failed to start once (e.g. `claude` wasn't found) never starting again until the background process restarted, showing the transcript as it was at that first try and no model or effort pickers. The chat's status now says why it couldn't start.
- Find a Homebrew install of Claude Code when VS Code starts without your shell's PATH.
- Fix **Restart Now** leaving Argus chat waiting and every agent running: it now ends the previous background process from the window, even one from an older Argus that ignores the request, along with its chats' Claude processes and their background commands. The background process also stops those processes itself when it exits while a chat is still busy.

## 0.19.0

- Start an Argus chat from a `vscode://importstar.argus-control-center/new-agent?prompt=...` link, in the window's first folder or the folder in `cwd`.
- Fix a chat that was stopped during its first reply failing to restart with "Session ID … is already in use".

## 0.18.0

### Highlights

- **Ask Claude to start another agent.** In an Argus chat, say "create another argus agent in this chat and ..." to
  add one to this chat's grid, or "create another argus agent and ..." to open it in its own tab. Claude writes its
  first message and can start it in a separate worktree when you want it kept apart.

  ![Several agents side by side in one grid](media/whats-new/0.17.0-agents.png)

- **See What's New pictures full size.** Click a picture on this page to open it full size; click again or press
  Esc to close it.

### Changes

- Add **Restart Now** to the warning shown when Argus chat waits for the previous background process after an update, so a chat with a background task that never finishes can't keep Argus chat from loading.
- Double-click an agent's title, or the group name, in the multi-agent grid to rename it, like on the Sessions board.
- Ask Claude in an Argus chat to "create another argus agent in this chat and ..." (joins this chat's grid) or "create another argus agent and ..." (opens its own tab).
- Keep unsent text in an agent's message box when the grid focuses one agent or goes back to all of them.
- Click a picture in What's New to see it full size; click again or press Esc to close it.
- Fix a workflow disappearing from the chat after a reload when the chat compacted while it ran, and include workflow agents in transcript search and token counts.

## 0.17.2

- Fix a multi-agent chat opened from the Sessions board showing its agents in a different order each time; they now keep the order they joined in.
- Show "open alone ↗" when you point at an agent in a group card on the Sessions board, so it's clear a click opens just that agent in its own tab.

## 0.17.1

- Right-click a link in the chat to copy its address or its text; the menu's Copy copies the address.

## 0.17.0

### Highlights

- **Chats keep running when you close the window.** Argus chat now runs its agents in a background process, so
  closing or reloading VS Code no longer stops them. A reply still running finishes, and reopening the chat shows it.
- **Agents are always on.** Run several agents on one task side by side without turning on a setting first. Click
  **+** in a chat to add a new or existing agent, and open a group's card to see them all in one grid.

  ![Three agents working side by side in one grid](media/whats-new/0.17.0-agents.png)

### Changes

- Argus chat runs in one background process per user instead of inside each window, so closing or reloading a window
  no longer stops its chats. A reply still running finishes, and reopening the chat shows it. Windows talk to the
  process over a local socket, so no network calls are added.
- Multi-agent mode is always on: the `argus.chat.experimentalMultiAgent` setting is gone.

## 0.16.1

- Fix long questions from Claude being cut off after two lines in the chat. The message queue's styles were
  clamping the question text too.
- Shift+Enter adds a new line in a typed answer or note to Claude's question, instead of sending it, and in **Or tell
  Claude what to do instead** on a permission request. These boxes grow to fit what you type.
- **What's New** after a patch release, such as 0.16.1, still shows the highlights of its minor version, with the
  patch's fixes added to the changes list.

## 0.16.0

### Highlights

- **Comment on parts of a plan.** Plans now show as full Markdown, with tables, links and highlighted code. Select
  any text in a plan to comment on it. The text stays highlighted and your comment shows right under it.

  ![A highlighted line in a plan with a comment card under it](media/whats-new/0.16.0-plan-comment.png)
- **Comment on rendered Markdown in diff review.** Switch a Markdown file to **Show rendered** and select text to
  comment on it. The comment is sent on the matching source line.

  ![A rendered Markdown table in diff review with a comment box under the selected row](media/whats-new/0.16.0-review-markdown.png)
- **Open and delete worktrees from the chat.** The chat's details pane lists each worktree with **Diff**, **Open**
  and **Delete**, so you can remove a worktree you're done with without a terminal.

### Changes

- Scrolling up in a side-by-side tile now loads earlier messages. Before, a tile showed only its last 12 rows.
- Fix a chat showing "Idle" and no "Working…" line while Claude runs tools in a turn you didn't start by sending a message, such as one started by another session.
- The Claude plan usage list shows every weekly limit the API returns (e.g. a per-model Fable limit), not just the four it knew by name.
- The plan pane renders plans as full Markdown (tables, links, nested lists, highlighted code), and text you comment on
  stays highlighted with its comment right under that line.
- Rendered Markdown in diff review: select text to comment on it. The text stays highlighted, the comment shows under
  that line and is sent on the matching source line.
- The chat's details pane has a **Plan** section that opens the latest plan, so it can be reopened after a window
  reload or with Text only on.
- Cards no longer show worktree and diff chips. The chat's details pane has Diff, Open and Delete for each worktree.

## 0.15.0

### Highlights

- **Run shell commands with `!`.** Start a message with `!` to run a command in the chat's folder and show its
  output live. Claude gets the command and output and replies, so after `! npm test` Claude explains any failures.

  ![A finished ! npm run lint card with its output, waiting to go to Claude](media/whats-new/0.15.0-shell.png)
- **Pick another agent with `#`.** Type `#` in a chat to pick any session on your board. It goes in as
  `#"<name>"`, so you can tell one agent to message or check on another.

  ![The # menu listing other sessions above the chat input](media/whats-new/0.15.0-agents.png)
- **Sign in to MCP servers from `/mcp`.** A remote server whose saved sign-in was rejected now shows
  **Authenticate**, and signing in happens in the panel instead of a terminal.

  ![A failed MCP server in the /mcp panel with Authenticate and the sign-in steps](media/whats-new/0.15.0-mcp-authenticate.png)
- **What's New.** After an update Argus opens this page once with the new version's release notes. Turn it off with
  `argus.whatsNew.showOnUpdate`, or open it any time with **Argus: What's New**.

### Changes

- `/mcp` **Authenticate** signs in from the panel: it opens the server's sign-in page in your browser, and the row
  waits there and updates by itself once the server reconnects. You don't need a terminal. If the browser page doesn't
  load after signing in (a remote window, say), paste its address into the row to finish. A CLI that can't do this
  still gets `claude /mcp` in a terminal.
- `/mcp` shows **Authenticate** on a remote server (http, sse or claude.ai connector) that failed to connect, not
  only on one that needs authentication. When the provider rejects the stored OAuth token (for example "The token
  hook target responded with an error"), the server reports failed and Reconnect only retries that token.
- A Reconnect error that matches the server's own error now shows once.
- Chat: type `#` to pick another session on the board. It's added as `#"<name>"`: the name Claude uses to message it
  when it's running, or its title when it isn't.

## 0.14.0

- Plugin API: `sessions.open(sessionId, { draft })` opens a session with `draft` in the chat's input box, unsent, so
  the user can edit it before sending.
- Plugin API: `sessions.review(sessionId, { prUrl | worktree })` opens the session with diff review on that PR or
  worktree.
- A worktree added with a path from a variable set earlier in the same command (`WT=<path> && git worktree add "$WT"`)
  now shows on the session card.

## 0.13.0

- Chat: an agent in the workflow pane has **Open conversation**, which shows its whole conversation (prompt, replies,
  tool calls and their output) the way the chat shows its own. It refreshes while the agent runs.
- Chat: a workflow agent's detail card grows to fit a long result instead of its text running past the card.
- Plan review has a **Keep planning** button on the chat's plan card and in the plan pane. It sends the plan
  back with any saved comments, or with none, instead of only offering approve.

## 0.12.0

- Chat shows the usage status bar's plan limits instead of each chat asking its own Claude process, which hit
  HTTP 429 with several chats open. With `argus.usage.enabled` off, chats no longer show plan limits.
- Chat header shows Claude in Chrome as a **Browser** badge. Click it to send `/chrome`.
- Multi-agent grid tiles keep their order when an agent or chat is added.

## 0.11.0

- Plugin API: `sessions.start` takes optional `model`, `effort` and `cwd` for the new chat.
- Session cards show the last synced PR states on startup, from `~/.claude/argus/prs.json`, instead of waiting for
  the first `gh` lookup.
- Diff review wraps long lines instead of scrolling sideways.
- Diff review has **Show rendered** for changed Markdown files. Click a rendered block to comment on it.
- Chat: a workflow launched from chat stays in the side pane after the chat reloads, with its agents and phases
  read from the run folder.

## 0.10.0

- Documentation site at [import-star.github.io/argus](https://import-star.github.io/argus/): features, every
  setting and command, plugins and the plugin API. The README has new screenshots.
- Sessions cards no longer have **add to grid**. Multi-agent grids are set up from inside a chat (**+ Agent**, or a grid tile's header).
- Grid tiles have **Pop out** (moves the agent to its own tab, as the old remove button did) and **Archive** (archives
  the agent as its board card would and removes its tile).
- One **+** with an arrow sits in the same place in a chat header and a grid bar: **+** starts a new agent, the
  arrow adds an existing chat. It replaces the grid's **+ Agent** and **Add session** buttons.
- A grid tile's expand button now fills the grid tab with that agent instead of opening it in a new tab. Click it
  again to see every agent.
- Header and grid action buttons are outlined.
- `/mcp` shows Reconnect, Enable and Disable on the server's row: "Reconnecting…" while it runs, then "Reconnected"
  or the error, instead of a toast. Servers that need authentication show **Authenticate** without Reconnect.
- The context meter moved from the chat header to **Usage** in the details panel. Clicking it still opens `/context`.
- The chat header no longer shows a PR badge: it only showed one PR. Every PR is listed in the details panel.
- The grid has the single chat's details panel (changed files, worktrees, PRs, subagents, usage) for one agent at a
  time: click a tile or pick its tab. A focused tile always shows it; the bar's panel button hides it otherwise.

## 0.9.0

- Archiving a chat from its header now closes the chat as soon as you confirm. Worktree and plugin cleanup runs
  afterwards, with the session's card showing "archiving…" until it's done.
- **Keep awake** has three modes in `argus.keepAwake.mode`: `off`, `on` (keeps the machine awake whatever the
  agents are doing) and `auto` (the old while-agents-run behaviour). When it isn't off, an **Awake** button in the
  chat header shows the mode and switches it. `argus.keepAwake.whileAgentsRun` is deprecated; `true` still means
  `auto` until you pick a mode.
- A reopened chat now shows the reply from a command that ran in its own subagent (such as a forked skill), which
  used to show only the prompt. **Text only** now shows these replies too, and a forked `/code-review` shows its
  findings in the findings card.
- Chat slash commands now match the Claude Code terminal instead of printing text or "use the terminal":
  - `/mcp` is a panel of MCP servers (status, errors, tools) with Enable/Disable, Reconnect and Authenticate. The
    header flags servers that failed or need authentication.
  - `/permissions` adds and removes allow, ask and deny rules and folders. `/hooks` lists hooks by event.
  - `/context`, `/usage` and `/skills` show bars and ranked lists. Clicking the header Context meter opens `/context`.
  - `/config` is a searchable settings panel. `/loops` lists and deletes loops. `/daemon` shows and stops the
    background service.
  - `/model`, `/effort`, `/output-style`, `/advisor`, `/autocompact` and `/color` open a picker when typed bare; with
    an argument they run as before. `/color` tints the chat header.
  - `/export`, `/copy`, `/branch` (`/fork`) and `/plan` run in Argus.
  - `/feedback`, `/privacy-settings`, `/install-github-app`, `/install-slack-app`, `/web-setup`, `/remote-env`,
    `/teleport`, `/ultraplan`, `/ultrareview` and `/autofix-pr` open in a terminal, like `/login`.
- A command's plain-text output (`/skill-doctor`, `/list-agents`) shows in a monospace block, so its columns line up.

## 0.8.3

- 0.8.2 was tagged but never published: its build failed after the Preact 11 upgrade. This release fixes the build
  and is the first on the Marketplace with 0.8.2's changes.
- Review's **This session** and **Last turn**, and the changed files in the details pane, no longer come up empty
  when the session's folder is reached through a symlink or junction (macOS's `/tmp` is one) or a short Windows
  path.

## 0.8.2

- A chat no longer opens blank after a resume while its shell was in another folder: a session now keeps the
  folder it started in, so Argus still finds its history.
- A worktree made with `cd <repo> && git worktree add ../<folder>` now shows on the session card. The hook used to resolve the
  path from the session's folder, not the `cd`.

## 0.8.1

- Argus is no longer marked Preview on the Marketplace.

## 0.8.0

- Plugin API: `registerChatExtension` lets a plugin run a script inside Argus chat, with buttons under Claude's
  replies (`addReplyAction`) and a floating overlay for its own controls.
- **Code-review findings** are now a collapsed list: each finding shows a HIGH / MED / LOW badge (from its category),
  its short summary and its file name. Opening one shows the issue, repro, likelihood and fix on separate rows, with
  **Fix** and **Skip** buttons that reply to Claude and **Ask**, which starts a message about that finding.
- Argus says when Claude Code is out of date (checked at startup and every 4 hours), once per release. **Argus:
  Install Claude Code** is now **Argus: Install or Update Claude Code** and runs `claude update` when it's already
  installed.
- PR chips on session cards show unresolved review comments (`💬 2`).
- A reopened chat keeps the model, effort and permission mode it started with. Before, a chat where none were picked
  followed `settings.json`, which picking a model or effort in any other chat changes.
- Opening a chat after a VS Code restart no longer opens a second tab when its old tab is still there but not yet
  shown: Argus switches to the old tab, and closes any duplicate once the old tab is restored.
- A chat no longer opens blank after it auto-compacts while its shell is in another folder: the compaction no
  longer moves the session's folder, so Argus still finds its history.
- Answering a question in a long chat no longer blanks the panel: picking an option scrolled the whole page to
  the option's hidden input, far below the chat.

## 0.7.0

- **Ask aside** no longer comes back blank on a session that had a finished background task waiting: it skips the
  empty result the CLI replays on resume and waits for the real answer. An empty answer now says so.
- New `argus.sessions.scope` value `folder`: a window shows only chats started inside its own folders, not
  every chat from the same git repo. Set it in Workspace settings to choose per window.
- **Keep awake while agents run**: turn on `argus.keepAwake.whileAgentsRun` and Argus stops the machine sleeping
  while any session in the window is working or scheduled, releasing 2 minutes after the last one stops. It uses a
  Windows power request, `caffeinate` on macOS or `systemd-inhibit` on Linux, held by a child process that exits
  with VS Code. `argus.keepAwake.keepScreenOn` (on by default) keeps the screen on too, which Windows Modern Standby
  laptops need. A **☕ Awake** status bar item shows while it's holding.
- Argus chat runs slash commands that the Claude Code SDK leaves out, because the CLI only has them in its own
  terminal screen: `/remote-control` (`/rc`), `/chrome` (Claude in Chrome), `/add-dir`, `/permissions`, `/hooks`,
  `/memory`, `/agents`, `/resume`, `/login`, `/logout` and `/plugin`. They show in the `/` menu. The header shows
  **Remote Control** and **Chrome** while those are on.
- Argus chats follow Claude Code's `remoteControlAtStartup` setting and `/chrome` **Enabled by default**. SDK
  sessions used to ignore both.

## 0.6.0

- Plugin API: `registerChatDetails` adds sections to the Details pane beside an Argus chat, drawn by the chat from
  plain data (rows, notes, a dropdown, buttons), with `onAction` for picks and presses. Optional on `ArgusApi`.
- No permission or question popup for a session whose chat is already in front of you; the chat shows the prompt.
- Questions in Argus chat: answered questions fold to one line with **Change**, options are numbered tiles with a
  **Recommended** tag, "Something else" is answered inline, and each answer can carry a note. Keys 1–9, ↑↓, Enter
  and Esc work. Once answered, the transcript shows a summary of the answers and notes.
- Question options on board cards show as pills, with descriptions on hover.
- Code-review findings (`ReportFindings`) show as a findings card in Argus chat: each finding's file and line (click
  to open), summary and failure scenario. They used to show only the tool name.

## 0.5.0

- **Argus chat is now how sessions open**, and no longer needs turning on: the `argus.chat.enabled` setting is gone.
  Opening a card, **New Chat** and notification buttons all open Argus chat. Argus no longer uses the Claude Code
  VS Code extension; it runs your installed `claude` directly.
- Archiving closes the session's Argus chat. Argus no longer looks for or closes Claude Code extension tabs.
- A finished reply counts as read when its Argus chat is in front of you, instead of when a Claude Code tab is.
- Opening a session that is still running elsewhere (a terminal, say) warns that two processes would share its
  transcript.
- **Argus: Install Claude Code**: when `claude` isn't installed, Argus offers to run Anthropic's official installer in
  a terminal, then opens `claude` once so you can sign in. Argus asks at startup (once per version) and whenever a
  chat can't start. It no longer falls back to the copy of `claude` inside the Claude Code extension.
- Review's **This session** and **Last turn**, and the changed files in a chat's details pane, find changes in a git
  repo nested inside the session's folder (or outside it) by diffing each file in its own repo. They used to show
  no changes for those files.
- **Changed files** in the details pane start collapsed.
- The **Text only** button has a solid background, so chat text no longer shows through it.
- Argus chat draws ` ```mermaid ` blocks as diagrams (Mermaid 12.2.0, strict security level), with **Show source**
  to switch to the code. A block that doesn't parse stays as code with the error shown. Mermaid loads only when a
  reply has a diagram; it adds about 1.4 MB to the extension download.

## 0.4.2

- Argus keeps the session tracking hook up to date by itself: after an update it replaces the hook script in
  `~/.claude/argus` on startup, so there's no need to run **Set Up Session Tracking** again. It never replaces a
  script written by a newer Argus.
- When session tracking does need you (it's off, a new Argus hooks more events, or the Node it was set up with is
  gone), the Sessions sidebar and the Control Center show a warning with a **Set Up Session Tracking** button, and
  a broken setup gets one notification per Argus version. Removing tracking on purpose turns the warning off.

## 0.4.1

- Argus chat on Windows: files a session edited show relative to the project in Details and Review, and files
  dropped from Explorer attach with their real path.
- A chat whose Claude process ended or crashed starts a new one, resuming the session, when you send the next
  message. It used to stay on "working" and drop the message.
- Review: unchanged lines after a file's last change show the right old-side line numbers when expanded.
- With chat on, archiving a session open in a Claude Code tab closes that tab instead of asking to open the session
  in Argus chat.
- A reply that finishes while its Claude Code tab is in front of you counts as read, so the card no longer stays in
  **Needs you** after the session ends.
- Argus chat looks up each worktree's branch at most every 10 seconds instead of on every board refresh, which could
  stall VS Code with several chats open.
- Chats keep their Scheduled timers between turns before Claude Code lists them as open.
- The board's refresh spinner stops when a PR lookup fails.
- The Control Center tab shows the Argus icon, like the chat and Welcome tabs.

## 0.4.0

Run **Argus: Set Up Session Tracking** again after updating: the session tracking hook changed.

- A **Settings** tab in the Control Center for every Argus setting, including the chat ones, with a toggle,
  dropdown or field for each, **Reset**, and a note when a workspace setting overrides the value. New command:
  **Argus: Settings**.
- **Argus chat (beta, off by default).** Turn on `argus.chat.enabled` to open Claude Code sessions in Argus's own
  chat panel instead of the Claude Code extension's tab. It runs your installed `claude` through the Claude Agent
  SDK, so sessions, settings and hooks are the same ones Claude Code uses. Permission prompts, questions and plan
  approvals show in the chat. New commands: **Argus: New Chat** and **Argus: Open Chats Side by Side**. New
  setting `argus.chat.claudePath`. New chats take model, effort and permission mode from Claude Code's own settings.
- With chat on, Control Center Sessions cards waiting on a permission or question from an Argus chat can be
  answered in place (**Allow once**, **Deny**, or pick an option and **Send answer**), and **add to grid** puts a
  card's chat in the side-by-side view.
- In a chat: **Rewind to here** restores files and the conversation to a message; **Fork from here** starts a new
  chat from any message; search with Cmd/Ctrl+F, including folded tool output; **Ask aside** (Cmd/Ctrl+;) asks a
  side question without touching the transcript; a queue to edit, reorder or send queued messages now; cost per
  turn under each reply; copy buttons on code blocks and replies; a `/` slash command menu; and pasting or dropping
  files. The details pane shows plan usage, background shells, monitors and agents (with output and stop), and the
  worktrees linked to the session.
- Review changes over a chat: This session, All vs main, Last turn, Uncommitted and PR tabs, with line comments sent
  to Claude. Unchanged lines expand on click. PR diffs are read from your local clone, with `gh` as the fallback.
  Diff chips on Sessions cards open this review; the **Argus: Review Worktree Diff** command is removed.
- A chat's name is sent to Claude Code with `/rename`, so `/resume` and other sessions show the same title.
- Chats with no open tab keep running until idle for `argus.chat.backgroundIdleMinutes` (default 60), so timers
  keep firing. A reply that finished after its tab closed still shows in Needs you.
- New settings: `argus.chat.textOnlyDefault` opens chats in Text only, and `argus.chat.hiddenModels` leaves models
  out of the model picker. The Settings tab has a search box.
- No "has finished" popup for a chat whose tab is already in front of you.
- **Agents (experimental).** Turn on `argus.chat.experimentalMultiAgent` for **+ Agent** in a chat header, which
  starts another chat in the same folder and opens the group side by side. The group shares one Sessions card: it
  sits in its most urgent member's column, lists each agent, and a click opens them all in the grid. Archiving the
  card archives every agent. With the setting off, forks open in their own tab and each agent has its own card.
- Sessions cards stay in the PR column while a PR merged or closed after the last prompt, so newly finished work is
  easy to spot. The board's refresh button spins while PR states refresh.
- Sessions cards no longer show the context, used and compacted token line.

## 0.3.0

- A **Scheduled** column and timer badges for sessions waiting on a wakeup, a cron job, or a background command,
  Monitor or agent. Timers come from the transcript and count only for open sessions, from when the Claude process
  started. Open columns now share the board's width evenly.
- Opening a chat's tab directly, not through Argus, marks a needs-you session as read.

## 0.2.1

Run **Argus: Set Up Session Tracking** again after updating: the first two fixes are in the session tracking hook.

- Card titles stay in step with Claude Code, including forks and `/rename`: Argus follows whichever title Claude
  Code wrote last. Only renaming the card itself locks its title.
- Worktrees added with flags before the path (`git worktree add -q -b <branch> <path>`), or by a command running
  in the background, are now linked to their session.
- Archiving a session closes its chat's VS Code tab.
- The Control Center board keeps each column's scroll position when it redraws.

## 0.2.0

- **Argus: Import Existing Claude Chats** adds chats from Claude Code's transcripts that Argus has no record of
  (from within `argus.sessions.retentionDays`), as idle or archived. Also on the Welcome page.
- Control Center Sessions tab: multi-select cards (ctrl/⌘-click, shift-click, `x`) to archive or unarchive them in
  bulk, with one cleanup prompt for the batch.
- Welcome page, opened once after the first install and from **Argus: Welcome**: shows whether session tracking
  is set up (with a button to set it up or update it), and how to add or write plugins.
- Plugin API: `context.secrets`, VS Code's SecretStorage with keys scoped to the plugin (optional field).

## 0.1.0

- Sessions board: a sidebar view of Claude Code sessions grouped into Needs you, Working, PR open, Idle and
  Archived, a status bar item, and the Sessions tab in the Control Center. Sessions stopped mid-turn show as
  interrupted in Needs you.
- Control Center Sessions tab: columns side by side, an optional row per repo (`g`), token use and
  compaction count per card, search through transcript prompts and replies including archived sessions, and
  running sub-agents per session.
- **Argus: Set Up Session Tracking** installs the hooks; **Argus: Remove Session Tracking** removes them.
  Uninstalling the extension does the same automatically.
- Session titles come from the first prompt, or from Claude Code's `/rename` once you use it, so Argus, `/resume`
  and other sessions all show the same name. Set Up Session Tracking removes the `argus-rename-session` skill
  that earlier builds installed.
- Notifications with an **Open Session** button appear in VS Code when a session needs attention, configurable with
  `argus.notifications`.
- PR status for sessions through the `gh` CLI, exposed to plugins as `api.prs`.
- A plugin API (`api/index.d.ts`, `api/webview.d.ts`): `registerTab`, `registerSessionChips`,
  `registerArchiveCleanup`, and `sessions.start` with a `link` back to a plugin's own item.
- Claude plan usage in the status bar (on by default); turn off with `argus.usage.enabled`. Reads the Claude Code
  sign-in from `~/.claude/.credentials.json` (or macOS keychain) and sends it only to Anthropic's undocumented
  usage endpoint.
- Plugins load from `~/.claude/argus/plugins` instead of installing as separate VS Code extensions. A plugin is a
  folder with an `argus-plugin.json` and a built entry point; **Argus: Reload Plugins** picks up a rebuild without
  reloading the window, and `argus.plugins.paths` loads one straight from a checkout. Argus asks once per folder
  before loading a plugin for the first time.
- Plugin settings live under `argus.plugins.config`, keyed by plugin id, with defaults from the plugin's manifest.
- The core writes `argus.d.ts` and `argus-webview.d.ts` into the plugins folder on every start, so a plugin can be
  type-checked against the Argus it runs on.
- Diff review built in (was the diff-review plugin): worktree and PR diffs with line comments copied back to the
  session. Syntax colours from vendored highlight.js 11.12.0 (`media/diff-review/vendor`, BSD-3-Clause).
- Argus logo (a watching eye ringed by twelve more, after Argus Panoptes) as the Marketplace icon, the activity bar
  icon and the Control Center header mark.
