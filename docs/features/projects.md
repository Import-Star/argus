---
title: Projects
parent: Features
nav_order: 8
---

# Projects

**Alpha: still being tested and likely to change.** Projects are off by default; turn them on with the `argus.projects.enabled` setting. Turning the setting off hides the Projects tab, commands, card labels and Overview pane; chats already in a project keep their project setup.

A project gives every chat you start in it the same setup: a goal, instructions, shared notes, folders and a model.
It is a local copy of Claude Code's cloud Projects, so a chat on this machine can follow it.

- **Argus: New Project** asks for a name, an optional goal and folders, and saves the project. The folder step lists the
  window's workspace folders, all ticked, plus **Choose other folders…**. The
  notification it shows offers **Edit Instructions** and **New Chat**.
- **Argus: New Chat in Project** starts a chat in the project's first folder, which must exist. Its other folders are added to the
  chat, so Claude can read and edit them. A project with no folders starts in your workspace folder.
- **Argus: Edit Project Instructions** opens the project's `instructions.md` in the editor. Only the first 16,000
  characters reach Claude.
- Each new chat is told the goal, the instructions and the project's notes index, and is asked to save anything every
  chat in the project should know as a note in the project's `memory` folder. Writing there doesn't ask for
  approval. Claude Code's own `CLAUDE.md` and memory still apply as usual.
- Changing the instructions changes new chats only. A chat that has already started may pick the changes up when its process restarts or the chat compacts.
- A project's thread model, effort and permission mode can be set in the conversation's **Settings** tab or in
  `project.json` as `threadModel`, `threadEffort` (`low`, `medium`, `high`, `xhigh` or `max`) and
  `threadPermissionMode` (`default`, `acceptEdits`, `plan` or `auto`, the modes the chat's permission picker offers).
  New chats in the project and the threads its conversation starts use them. Unset ones follow your usual
  defaults. **Your default** permission mode is whatever Claude Code's settings give, which lets threads edit files and run
  commands without asking unless you have set it otherwise; pick **Ask before edits** to make them ask.
- **Argus: Open Project Conversation** opens the project's one conversation, creating it the first time; its message
  box then holds a draft, sent only if you send it. It asks Claude to recommend folders to add and what the
  project instructions should say, for you to confirm, then to start one thread that explores the code and proposes
  next steps. This follows Claude Code's Setup recommendations, which also suggest scheduled tasks; Argus has none. The conversation is told to coordinate: answer quick questions itself, start one thread per unrelated task
  with a prompt that holds the whole task, send a follow-up to the thread that owns the work, say which thread got
  what, wait for a go-ahead when you ask for proposals first, keep to limits you give it, and save your preferences and
  decisions to the project notes. A thread is told to end each turn with a short report (what it did, how it checked,
  the branch and pull request, what it needs), to stop and say so when something it needs is missing, and to work on a
  new branch rather than the default one unless the project instructions say otherwise. It is a normal chat
  with three extra tools: `start_thread` starts a chat in one of the project's folders with a first message,
  `list_threads` shows each thread's state (including one still working in the background, scheduled to run again or interrupted) and last message, and `message_thread` sends a thread a message. Ask it to
  take a task and it starts a thread for it. These tools run without asking, and only this chat has them.
- A thread keeps the title `start_thread` gave it: Claude Code's generated title doesn't replace it. Rename the thread
  on its card, or with `/rename` in the thread.
- The conversation also has `update_setup`, to add folders to the project and replace its instructions. Every call
  shows a **Setup recommendations** card in the chat, whatever the chat's permission mode: each change is ticked, untick
  the ones you don't want, then **Update setup** applies the rest, or **Dismiss** applies none. A folder that doesn't
  exist or is already in the project is skipped. New threads get the change; this conversation gets the new
  instructions on its next turn, and threads already running keep what they started with. Threads run
  in Argus's background process, so they keep going when you close the window, and use your usual permission mode: a
  thread that needs approval waits under **Waiting on you**. If you update Argus while a thread nobody has opened is
  waiting on an approval with no message queued and no background task, the update stops it; otherwise the update waits; `message_thread` or opening it from the Overview pane resumes it. A
  new thread's folder must be one of the project's folders; a thread you message later resumes in the folder it started in, even if that folder has since been removed from the project. `message_thread` says when a message was only queued because
  the thread is working or waiting on an approval.
- A thread reports back only for a turn the project conversation started (with `start_thread` or `message_thread`).
  When that turn ends or fails with no background task still running, Argus sends the thread's last message (or a line saying it stopped) to the conversation
  as a report, once, and the conversation tells you what it says. If the turn leaves a background task running, such as a Workflow, the report waits
  for the turn that reads the task's result. Typing into a thread yourself starts a turn that
  doesn't report, and doesn't cancel a report the conversation is owed. If the conversation has been closed, Argus reopens it in the background to receive the report, so it
  works with no window open. The transcript shows a report as one line, `Report from thread "<title>"`.
  The report carries the thread's own permission class. A conversation that bypasses permissions gets a short note instead when the thread doesn't, because the SDK would hold the report with no way to release it; use `list_threads` to read the thread's last message. A thread you stop reports that it was stopped.
- A thread waiting on a permission prompt, a question or a plan approval also shows it as a card in the project
  conversation, under the thread's name, with the buttons the thread itself shows: **Allow once**, **Always allow** and
  **Deny**, the question's choices, or the plan with **Approve, accept edits**, **Approve, ask before edits** and
  **Keep planning**. Only your click answers it: the conversation's Claude has no tool that can. Answering in either
  place removes the card from both, and answering a prompt that has gone (the thread stopped or Argus restarted)
  does nothing. Several waiting threads show one card each, oldest first. **Open thread** opens the thread beside the
  conversation; while it is there, its prompt shows only in the thread. `list_threads` shows such a thread as waiting
  on you, and the conversation's Claude is told to say so rather than report it as working.
- **Worktree per thread** (a switch in the conversation's **Settings** tab, `worktrees` in `project.json`, off by default):
  `start_thread` first runs `git worktree add` in the thread's folder, on a new `argus/<title>` branch from its current
  commit at `<folder>/.claude/worktrees/<title>`, and starts the thread there. A repeated title, or two threads started at once with the same title, gets a number. Argus
  adds `.claude/worktrees/` to the repo's `.git/info/exclude`, so the main checkout stays clean. If the folder isn't the
  top level of a git repo, or git fails, the tool returns an error and starts no thread; if the thread then fails to
  open, its worktree and branch are removed. Archiving the chat offers to
  remove the worktree as for any session. Setup a fresh checkout needs (installs, env files) belongs in the project's instructions.
- **Pause** (a button in the conversation's **Settings** tab, `paused` in `project.json`) stops the project's threads without losing
  anything. While paused, `start_thread` and `message_thread` return an error, **New Chat in Project** and the Settings tab's
  **New chat** refuse with a message, working threads are interrupted, and reports are not sent: a report a thread
  owes stays owed and goes out when the thread's next turn ends after you **Resume**, while the report of a thread
  that was stopped is dropped. The conversation's header and the Projects tab show it as paused.
- **Delete** in the conversation's **Settings** tab asks first, then removes the project's folder under `~/.claude/argus/projects`:
  its instructions, notes and thread list. Its chats stay as ordinary chats. **Archive** hides a project instead.
- A thread in **Idle** for more than a week (counted from when you dismissed it, if it was interrupted) shows under **Resolved**. Nothing is written: it moves back to Idle on its
  next activity.
- Notifications: a project thread that starts waiting on you uses the same `argus.notifications` setting and
  notification as any session, with a button that opens it, when the thread's folder is in the window's session scope.
  No popup shows for a thread's prompt while its project conversation is in front of you, because the card is there.
- **Argus: Move Chats to Project…** makes chats that started before the project its threads. Run it from the command palette, a session's right-click menu in the sidebar, or **Move to project…** on the Sessions board's bulk bar when cards are selected. A moved chat gets the project setup the next time its process starts: an idle Argus chat restarts at once; a busy one, or one open in another window, when its Claude process next starts or you type `/restart` in it. A chat in another project leaves that project. Argus refuses project conversations and chats running in another Claude Code process, such as a terminal, until you close them there. The notification offers **Ask for Summaries**, which has the project conversation ask each moved chat with `message_thread` what it was working on, what's done and what's left.
- A fork of a project chat stays in the project. A chat that isn't in a project behaves as before.

## The project's page

A project opens as its conversation: the chat is the project's page, and the **Overview** pane beside it holds the
threads, the context and the settings. The chat's header shows the project's name as a picker. Pick another project
there to open its conversation, or **New project…** to create one.

The **Projects** tab in the Control Center is a short list: one row per project with its goal and a count of its
threads by state, and **paused** or **archived** when it is. Press a row to open that project's conversation. A row
is marked when a thread is waiting on you. **New project** creates one, and **Show archived** lists the archived
ones. The counts cover a project's chats from every VS Code window, not only the folders of this one.

Each project chat's card on the Sessions board
carries a label with the project's name; click it to open the project conversation. The Sessions board shows a project as its conversation only: the project's threads are left off the board while the conversation's card is on it, and that card sits under Needs you when any thread waits on a permission prompt, question or plan, under Working when any thread is working or has a background command, Monitor or agent still running, or under Scheduled when one only waits on a wakeup or cron job. A finished thread you haven't opened doesn't move it, because its report already went to the conversation. An archived conversation's card also sits under Needs you while a thread waits on you; it stays archived on disk and goes back to Archived once nothing is waiting. A conversation under Needs you because of its threads keeps its title and names one of them: whether it waits on a permission, a question or was interrupted, how long it has waited, and how many others wait (`+2 more`). A permission prompt or question comes before an interrupted thread, then the longest wait. The card names the thread even while the conversation has an unread reply; when the conversation has a prompt or an interrupted turn of its own, the card shows that instead. The sidebar list and the status bar's picker show the same. The threads are in the Overview pane, where an [interrupted one](#interrupted-threads) says **interrupted**. On the Sessions board, **by project** (`p`) splits
the columns into one row per project, with chats outside a project under "No project". 

Projects live in `~/.claude/argus/projects/<id>/`: `project.json`, `instructions.md`, `memory/` and one file per
chat in `threads/`. The goal, instructions and notes index are sent to Claude in the system prompt of the project's chats; Argus sends them nowhere else.

### Interrupted threads

A thread whose turn was cut short (Esc, a crash, or a process that ended while it waited on a prompt) puts its project
under Needs you. To continue it, ask the conversation to message it, or press its row and send it a message. To leave
it unfinished, dismiss it:

- **mark read** on the project's card, in the Sessions tab or the sidebar, dismisses all of the project's interrupted
  threads. Threads waiting on a permission prompt or a question still need you.
- Opening the interrupted thread itself dismisses that one. Opening only the project conversation doesn't.

A dismissed thread moves to **Idle**, still says **interrupted** in the Overview pane and beside the conversation, and can be continued later. If it is continued and cut
short again, it needs you again. The dismissal is saved in the thread's session record, so it applies in every window
and after a reload.

## Overview pane

The project conversation's side pane is an **Overview** with four tabs; **Threads** is the default. Other chats keep the usual Details pane.

- **Threads**: every thread grouped by state, with a count per group:
  - **Ready for review**: an open PR is linked and nothing else needs you.
  - **Waiting on you**: a permission, a question or an interrupted chat you haven't dismissed. The row says which. A finished thread you haven't opened goes under Ready for review, Idle or Resolved, because its report already went to the conversation.
  - **Working** (also a thread with background work running, or waiting on a wakeup or cron job), **Idle**, and **Resolved** (archived on the board, or idle for more than a week; **resolve** archives a chat, **unarchive** brings it back).

  A row shows the title, what it is waiting on or its last message, the folder or worktree, its PRs with their state, and its age. A chat that has no session record yet isn't listed. With no threads it says Claude starts them when you hand it work.
- **Context**: the goal, the project's folders, `instructions.md` with its length out of the 16,000 characters that reach Claude, and the notes in the project's `memory` folder (`MEMORY.md` first). Press the instructions or a note to open it in the editor.
- **Settings**: the name, goal, conversation model, and the model, effort and permission mode threads start with; **Save** writes them. Below are the folders (**Add folder**, **remove**), **Worktree per thread**, **Edit instructions**, **Open notes**, and the project's **New chat**, **Pause**, **Archive** and **Delete**.
- **Details**: the usual [Details pane](chat.md#details-pane).

### A thread opens beside the conversation

Press a thread's row and it opens in the same tab, between the conversation and the Overview pane, so the
conversation stays on screen. It has its own message box, permission prompts and **Stop**. Press another row to
swap threads, the same row or **Close thread** to close it, or **Open in its own tab** to move it to a tab of its
own. Keyboard shortcuts (search, Text only, effort) go to whichever of the two chats holds the focus. In a window
under 1100px wide the Overview pane hides while a thread is open. When the conversation is one tile of a chat grid,
a thread opens in its own tab instead.

The pane updates when a thread changes state and when the project, its instructions or its notes change on disk.
