---
title: Sessions board
parent: Features
nav_order: 1
---

# Sessions board

A sidebar view (the Argus icon in the activity bar) groups your Claude Code sessions into columns. Cards move on
their own as session state changes.

Under each session, the sidebar lists the worktrees it made and its Docker Compose projects: the ones it started
with `docker compose up`, `run` or `create`, and the ones running from its worktrees. A green light means the
project has a running container, an empty circle that its containers are all stopped. The chat's Details pane shows
the same projects. Argus checks Docker every 10 seconds while the VS Code window has focus. On Windows, when Docker
Engine runs inside WSL rather than on the Windows PATH, set `argus.docker.wslDistro` to the distro's name (for
example `Ubuntu`): Argus then runs `wsl.exe -d <distro> -- docker` and maps its `/mnt/c/...` folders to `C:\...`.

| Column | What's in it |
|---|---|
| **Needs you** | A permission request, a question, a finished reply you haven't read, or a session stopped mid-turn (shown as **interrupted**). |
| **Working** | Claude is running a turn. |
| **Scheduled** | Waiting on a wakeup, a cron job, or a background command, Monitor or agent. Cards show timer badges. Only open sessions, and only timers set since their Claude process started. A background agent counts until Claude Code records it as finished, including while it waits on commands of its own. |
| **Idle** | Nothing happening. |
| **PR open** | The session opened a PR that's still open, or one merged or closed after its last prompt. |
| **Archived** | Done: see [Archiving](#archiving). |

A [project](projects.md) is under **Working**, not Scheduled, while one of its threads has a background command, Monitor
or agent running. When it is under **Needs you** for an interrupted thread, **mark read** on its card
[dismisses it](projects.md#interrupted-threads).

**Scheduled** and **Archived** show as a thin strip until you click them open.

**Needs you** lists cards by what they need from you: a tool waiting for approval first, then a question, then an
interrupted session, then a finished turn that wrote or edited a file or opened a PR, then a finished turn that only
replied in text. Within each of those, the newest is first. A turn whose files were all written by sub-agents counts
as a text reply.

- The activity bar badge counts sessions that need you. A status bar item shows how many there are and the longest
  wait; click it to jump to one (or run **Argus: Sessions Needing You**). These and the Sessions tab's badge count a
  [project](projects.md) once, when its conversation or one of its threads waits on you; the entry names the thread it is
  there for ([which one](projects.md#the-projects-page)) and opens the project conversation.
- The sidebar lists the same cards as the board: a project shows as its conversation, and its threads are in the
  conversation's [Overview pane](projects.md#overview-pane).
- Open a session from its card: it opens in [Argus chat](chat.md), resuming the session.
- Each VS Code window shows only its own sessions: those started in the window's workspace folders, or in any
  checkout or worktree of the same git repo. Set `argus.sessions.scope` to `folder` in a window's Workspace settings
  to show only that window's folders, or `all` to see every session in every window. A window with no folder open
  shows everything.
- A card's title is the session's first prompt until Claude names it; a [project](projects.md) thread keeps the title it
  was started with. Double-click the title (or use **Rename
  Chat**) to rename it in Argus. Claude Code's `/rename` also works, and changes the name in `/resume` and for other
  sessions too. Once you rename a card, Argus keeps that name.
- Cards show open PRs with their checks, review decision and unresolved review comments (`💬 2`). A
  `+ 2 merged · 1 closed` chip shows the merged and closed ones too; click it again to hide them.
  A PR that was closed as a draft shows as closed, not draft. PRs that a session's sub-agents and workflow agents
  open with `gh pr create`, from the Bash or PowerShell tool, show on the parent session's card too. When that command's output was cut before the URL
  (e.g. piped through `tail -1`), Argus looks the PR up from its branch with `gh pr list`. For a PR opened some other way, ask Claude to run
  `node ~/.claude/argus/session-tracker.ts set --pr <url>` (add `--session <id>` outside the session).
- Sessions that share one Argus chat group (a chat with other agents added to it) show as one card, with a summary like
  `1 needs you · 2 working`. Opening it shows them side by side.
- Worktree and [diff review](review.md) links are in the chat's details pane, not on the card.
- A [plugin](../plugins/index.md) can claim sessions to show in its own tab, e.g. short-lived PR review chats. The
  board and the sidebar leave claimed sessions out, but they still count toward **Needs you**, the badges, the status
  bar item and notifications, and Argus search still finds them.

## Keyboard

| Key | Action |
|---|---|
| `/` | Search |
| `j` / `k` | Move between cards |
| `Enter` | Open |
| `e` | Archive |
| `x` | Select for bulk actions |
| `Esc` | Clear the selection |
| `n` | New chat |
| `g` | Group by repo (Control Center) |
| `p` | Group by project (Control Center, once a chat is in a project) |

## Archiving

Archive a session by hand: the card's **archive** button, `e`, or **Archive** in the sidebar. Nothing archives a
session for you. A session whose PR was merged or closed since your last message stays in **PR open** until you
message it again, then moves to **Idle**. When the session has worktrees, archiving offers to remove them, shows how
many uncommitted files each one has, and offers a force removal that deletes those files. Installed plugins can add their
own cleanup steps; you are asked first. It also offers to remove Docker Compose projects the session started
(`docker compose up`, `run` or `create`) or that run from one of its worktrees, with their volumes, unless another
active session uses them. Archiving closes the session's Argus chat. Sending a new prompt to an archived session
brings it back.

## Notifications

A warning when a session needs permission or asks a question, and an info message when it finishes. The **Open
Session** button jumps straight to the session. No popup shows for a session whose chat is already in front of
you, or for a project thread's prompt while its project conversation is in front of you, which shows it as a card. Nor does one show for a session you interrupted, or for sessions already waiting when the window opens. Set `argus.notifications` to `input` (permission and questions only) or `off`.

## Old sessions

Argus keeps a record for each session. Once a session is archived and closed, its record is deleted
`argus.sessions.retentionDays` days (30 by default) after it was archived, and it leaves the board. Sessions that aren't
archived stay however old they are. **Argus: Import Existing Claude Chats** adds chats
from Claude Code's own transcripts from within that many days, as idle or archived.
