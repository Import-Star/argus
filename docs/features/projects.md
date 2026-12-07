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
carries a label with the project's name; click it to open this tab.

Projects live in `~/.claude/argus/projects/<id>/`: `project.json`, `instructions.md`, `memory/` and one file per
chat in `threads/`. The goal, instructions and notes index are sent to Claude in the system prompt of the project's chats; Argus sends them nowhere else.
