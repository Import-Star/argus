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
- A project's `project.json` can set `threadModel` and `threadEffort` (an effort level such as `high`); new chats in the
  project use them, and unset ones follow your usual defaults. Edit the file by hand until the Projects tab lands.
- A project is removed by deleting its folder.
- A fork of a project chat stays in the project. A chat that isn't in a project behaves as before.

Projects live in `~/.claude/argus/projects/<id>/`: `project.json`, `instructions.md`, `memory/` and one file per
chat in `threads/`. The goal, instructions and notes index are sent to Claude in the system prompt of the project's chats; Argus sends them nowhere else.
