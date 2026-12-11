---
title: Projects
parent: Features
nav_order: 8
---

# Projects

**Alpha: still being tested and likely to change.** Projects are off by default; turn them on with the `argus.projects.enabled` setting. Turning the setting off hides the Projects tab, commands, card labels and Overview pane; chats already in a project keep their project setup.

A project gives every chat you start in it the same setup: a goal, instructions, shared notes, folders and a model.
It is a local copy of Claude Code's cloud Projects, so a chat on this machine can follow it.

- **Argus: New Project** asks for a name, an optional goal and optional folders, and saves the project. The
  notification it shows offers **Edit Instructions** and **New Chat**.
- **Argus: New Chat in Project** starts a chat in the project's first folder, which must exist. Its other folders are added to the
  chat, so Claude can read and edit them. A project with no folders starts in your workspace folder.
- **Argus: Edit Project Instructions** opens the project's `instructions.md` in the editor. Only the first 16,000
  characters reach Claude.
- Each new chat is told the goal, the instructions and the project's notes index, and is asked to save anything every
  chat in the project should know as a note in the project's `memory` folder. Writing there doesn't ask for
  approval. Claude Code's own `CLAUDE.md` and memory still apply as usual.
- Changing the instructions changes new chats only. A chat that has already started may pick the changes up when its process restarts or the chat compacts.
- A project's thread model, effort and permission mode can be set in the Projects tab's **Settings** or in
  `project.json` as `threadModel`, `threadEffort` (`low`, `medium`, `high`, `xhigh` or `max`) and
  `threadPermissionMode` (`default`, `acceptEdits`, `plan` or `auto`, the modes the chat's permission picker offers).
  New chats in the project and the threads its conversation starts use them. Unset ones follow your usual
  defaults. **Your default** permission mode is whatever Claude Code's settings give, which lets threads edit files and run
  commands without asking unless you have set it otherwise; pick **Ask before edits** to make them ask.
- **Argus: Open Project Conversation** opens the project's one conversation, creating it the first time; its message
  box then holds a draft asking Claude to look over the project and propose the first threads, which is sent only if you
  send it. The conversation is told to coordinate: answer quick questions itself, start one thread per unrelated task
  with a prompt that holds the whole task, send a follow-up to the thread that owns the work, say which thread got
  what, wait for a go-ahead when you ask for proposals first, keep to limits you give it, and save your preferences and
  decisions to the project notes. A thread is told to end each turn with a short report (what it did, how it checked,
  the branch and pull request, what it needs), to stop and say so when something it needs is missing, and to work on a
  new branch rather than the default one unless the project instructions say otherwise. It is a normal chat
  with three extra tools: `start_thread` starts a chat in one of the project's folders with a first message,
  `list_threads` shows each thread's state and last message, and `message_thread` sends a thread a message. Ask it to
  take a task and it starts a thread for it. These tools run without asking, and only this chat has them. Threads run
  in Argus's background process, so they keep going when you close the window, and use your usual permission mode: a
  thread that needs approval waits under **Waiting on you**. If you update Argus while a thread nobody has opened is
  waiting on an approval with no message queued and no background task, the update stops it; otherwise the update waits; `message_thread` or opening it from the Projects tab resumes it. A
  new thread's folder must be one of the project's folders; a thread you message later resumes in the folder it started in, even if that folder has since been removed from the project. `message_thread` says when a message was only queued because
  the thread is working or waiting on an approval.
- A thread reports back only for a turn the project conversation started (with `start_thread` or `message_thread`).
  When that turn ends or fails with no background task still running, Argus sends the thread's last message (or a line saying it stopped) to the conversation
  as a report, once, and the conversation tells you what it says. Typing into a thread yourself starts a turn that
  doesn't report, and doesn't cancel a report the conversation is owed. If the conversation has been closed, Argus reopens it in the background to receive the report, so it
  works with no window open. The transcript shows a report as one line, `Report from thread "<title>"`.
  The report carries the thread's own permission class. A conversation that bypasses permissions gets a short note instead when the thread doesn't, because the SDK would hold the report with no way to release it; use `list_threads` to read the thread's last message. A thread you stop reports that it was stopped.
- **Worktree per thread** (a switch in the Projects tab's **Settings**, `worktrees` in `project.json`, off by default):
  `start_thread` first runs `git worktree add` in the thread's folder, on a new `argus/<title>` branch from its current
  commit at `<folder>/.claude/worktrees/<title>`, and starts the thread there. A repeated title, or two threads started at once with the same title, gets a number. Argus
  adds `.claude/worktrees/` to the repo's `.git/info/exclude`, so the main checkout stays clean. If the folder isn't the
  top level of a git repo, or git fails, the tool returns an error and starts no thread; if the thread then fails to
  open, its worktree and branch are removed. Archiving the chat offers to
  remove the worktree as for any session. Setup a fresh checkout needs (installs, env files) belongs in the project's instructions.
- **Pause** (a button in the Projects tab, `paused` in `project.json`) stops the project's threads without losing
  anything. While paused, `start_thread` and `message_thread` return an error, **New Chat in Project** and the tab's
  **New chat** refuse with a message, working threads are interrupted, and reports are not sent: a report a thread
  owes stays owed and goes out when the thread's next turn ends after you **Resume**, while the report of a thread
  that was stopped is dropped. The tab shows **Paused** beside the project's name.
- **Delete** in the Projects tab asks first, then removes the project's folder under `~/.claude/argus/projects`:
  its instructions, notes and thread list. Its chats stay as ordinary chats. **Archive** hides a project instead.
- A thread in **Idle** for more than a week shows under **Resolved**. Nothing is written: it moves back to Idle on its
  next activity.
- Notifications: a project thread that starts waiting on you uses the same `argus.notifications` setting and
  notification as any session, with a button that opens it, when the thread's folder is in the window's session scope.
- A fork of a project chat stays in the project. A chat that isn't in a project behaves as before.

## Projects tab

The **Projects** tab in the Control Center lists your projects as pills; pick one to open its project conversation and see its chats grouped by state:

- **Ready for review**: an open PR is linked and nothing else needs you.
- **Waiting on you**: a permission, a question, an unread finished reply or an interrupted chat. The row says which.
- **Working**, **Idle**, and **Resolved** (archived on the board, or idle for more than a week; **resolve** archives a chat, **unarchive** brings it back).

The tab shows a project's chats from every VS Code window, not only the folders of this one. A chat that has no
session record yet isn't listed. A project's buttons start a chat, edit its instructions, open its notes folder,
pause, archive and delete it. **Settings** edits the name, goal, models, effort, permission mode and folders. Each project chat's card on the Sessions board
carries a label with the project's name; click it to open the project conversation. The Sessions board shows a project as its conversation only: the project's threads are left off the board while the conversation's card is on it, and that card sits under Needs you when any thread waits on a permission prompt, question or plan, or Working when any thread is working. A finished thread you haven't opened doesn't move it, because its report already went to the conversation. The threads are in the Overview pane and the Projects tab. On the Sessions board, **by project** (`p`) splits
the columns into one row per project, with chats outside a project under "No project". 

Projects live in `~/.claude/argus/projects/<id>/`: `project.json`, `instructions.md`, `memory/` and one file per
chat in `threads/`. The goal, instructions and notes index are sent to Claude in the system prompt of the project's chats; Argus sends them nowhere else.

## Overview pane

The project conversation's side pane is an **Overview** with three tabs; **Threads** is the default. Other chats keep the usual Details pane.

- **Threads**: every thread under the same groups as the Projects tab (including the week-idle rule), with a count per group. A row shows the title, what it is waiting on or its last message, the folder or worktree, its PRs with their state, and its age. Press a row to open the thread; **resolve** archives it and **unarchive** brings it back. With no threads it says Claude starts them when you hand it work.
- **Context**: the goal, the project's folders, `instructions.md` with its length out of the 16,000 characters that reach Claude, and the notes in the project's `memory` folder (`MEMORY.md` first). Press the instructions or a note to open it in the editor. **Project settings** opens the Projects tab on this project with Settings open.
- **Details**: the usual [Details pane](chat.md#details-pane).

The pane updates when a thread changes state and when the project, its instructions or its notes change on disk.
