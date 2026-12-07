---
title: Projects
parent: Features
nav_order: 8
---

# Projects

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
- A project's thread model and effort (an effort level such as `high`) can be set in the Projects tab's **Settings**
  or in `project.json` as `threadModel` and `threadEffort`; new chats in the project use them, and unset ones follow
  your usual defaults.
- **Argus: Open Project Conversation** opens the project's one conversation, creating it the first time. It is a normal chat
  with three extra tools: `start_thread` starts a chat in one of the project's folders with a first message,
  `list_threads` shows each thread's state and last message, and `message_thread` sends a thread a message. Ask it to
  take a task and it starts a thread for it. These tools run without asking, and only this chat has them. Threads run
  in Argus's background process, so they keep going when you close the window, and use your usual permission mode: a
  thread that needs approval waits under **Waiting on you**. If you update Argus while a thread nobody has opened is
  waiting on an approval with no message queued and no background task, the update stops it; otherwise the update waits; `message_thread` or opening it from the Projects tab resumes it. A
  thread's folder must be one of the project's folders. `message_thread` says when a message was only queued because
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
- A project is removed by deleting its folder. **Archive** in the Projects tab hides it from the list instead.
- A fork of a project chat stays in the project. A chat that isn't in a project behaves as before.

## Projects tab

The **Projects** tab in the Control Center lists your projects as pills; pick one to see its chats grouped by state:

- **Ready for review**: an open PR is linked and nothing else needs you.
- **Waiting on you**: a permission, a question, an unread finished reply or an interrupted chat. The row says which.
- **Working**, **Idle**, and **Resolved** (archived on the board; **resolve** archives a chat, **unarchive** brings it back).

The tab shows a project's chats from every VS Code window, not only the folders of this one. A chat that has no
session record yet isn't listed. A project's buttons start a chat, edit its instructions, open its notes folder and
archive it. **Settings** edits the name, goal, models and folders. Each project chat's card on the Sessions board
carries a label with the project's name; click it to open this tab. On the Sessions board, **by project** (`p`) splits
the columns into one row per project, with chats outside a project under "No project". The project conversation's
Details pane has a **Threads** section: its threads by state, each a button that opens the thread. It shows up to 30, cutting Resolved first, and points to the Projects tab for the rest.

Projects live in `~/.claude/argus/projects/<id>/`: `project.json`, `instructions.md`, `memory/` and one file per
chat in `threads/`. The goal, instructions and notes index are sent to Claude in the system prompt of the project's chats; Argus sends them nowhere else.
