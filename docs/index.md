---
title: Home
layout: home
nav_order: 1
---

# Argus

Mission control for [Claude Code](https://claude.com/claude-code) in VS Code. See every Claude Code session at a
glance, know which ones are waiting on you, and work with them in Argus's own chat.

![The Argus Control Center: sessions sorted into Needs you, Working, Idle and PR open](assets/dashboard.png)

- **[Sessions board](features/sessions-board.md)**: every session sorted into **Needs you**, **Working**,
  **Scheduled**, **Idle**, **PR open** and **Archived**, updating live as Claude works.
- **[Argus chat](features/chat.md)**: sessions open in Argus's own chat, with permission prompts, plan approvals,
  rewind, fork and review.
- **[Chat widgets](features/chat.md#widgets)**: Claude can show a slider, calculator, form or chart as an
  interactive card in the chat.
- **[Diff review](features/review.md)**: review a worktree's or PR's changes, comment on lines, and send the
  comments to the session.
- **[Agents](features/agents.md)**: several agents on one task, side by side.
- **[Projects](features/projects.md)**: start chats that share a goal, instructions, notes and folders, and see them grouped by state.
- **[Notifications](features/sessions-board.md#notifications)**: when a session needs permission, asks a question
  or finishes, with a button straight to it.
- **PRs and worktrees**: each card shows the PRs and git worktrees the session made, including PRs its sub-agents
  and workflow agents open, even when the `gh pr create` output was cut before the URL.
- **[PR comments and conflicts](features/chat.md#pr-comments-and-conflicts)**: optionally tell the chat that owns a PR
  when it gets new comments or a merge conflict.
- **[Plan usage](features/usage-and-keep-awake.md)**: your Claude plan usage in the status bar.
- **[Argus Desktop](desktop.md)**: the same board, chat and plugins as a standalone app for Windows, macOS and Linux, without VS Code.
- **[Plugins](plugins/index.md)**: install official plugins, such as Memory, from the Plugins tab, or add your own Control Center tabs, card chips, archive steps and chat extensions.

[Get started](getting-started.md){: .btn .btn-primary }
[Install from the Marketplace](https://marketplace.visualstudio.com/items?itemName=importstar.argus-control-center){: .btn }
