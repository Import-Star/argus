---
title: Control Center
parent: Features
nav_order: 2
---

# Control Center

Run **Argus: Open Control Center** for the full-size view. It holds the Sessions tab, a Plugins tab for installing
[plugins](../plugins/index.md) (also **Argus: Browse Plugins**), a tab for each installed plugin that has one, and a
Settings tab.

![The Control Center Sessions tab](../assets/dashboard.png)

## Sessions tab

Everything the [sidebar](sessions-board.md) has, plus:

- Columns side by side. Press `g` (or click **by repo**) to split them into one row per repo, with repos that need
  you first. Once a chat belongs to a project, press `p` (or click **by project**) to split them by project instead.
- Search through every prompt and reply in each session's transcript, archived sessions included, with the
  matching text shown on the card. It starts at three characters.
- The sub-agents running in each session, by type. Each background agent also gets a badge with what it is doing and
  how long it has run; hover it for the agent type, model and worktree branch.
- Cards waiting on a permission or question from an Argus chat expand in place: **Allow once**, **Always allow** (the
  button shows the rule it saves) or **Deny**, or choose an option and **Send answer**. For a plan approval, click
  the card to open the chat.
- Every card shows **archive**, and **mark read** when it has a finished reply you haven't read, or when a
  project is there for an [interrupted thread](projects.md#interrupted-threads), which it dismisses. Click anywhere else on a card to open its chat.
- Multi-select for bulk archiving: ctrl/⌘-click cards, shift-click for a range, or press `x` on the selected card.
  A bar shows how many are picked with **Archive** (or `e`), **Unarchive**, **Move to project…** (when `argus.projects.enabled` is on), **Select all shown** and **Clear**
  (`Esc`). Worktree and plugin cleanup for the whole batch is offered in one prompt.

## Search

Press `Cmd+K` (`Ctrl+K` on Windows and Linux) in the Control Center or an Argus chat, or run **Argus: Search**, to
search every chat in this window's scope by title, repo and transcript, archived chats included, plus the items
plugins add (Work board cards, ECS services and so on). Results are grouped by where they came from, with the
matching text shown under each one. Arrow keys move, `Enter` opens the chat or the plugin's tab on that item, `Esc`
closes. Elsewhere in VS Code, `Cmd+K` keeps its usual two-key shortcuts.

## Settings tab

**Argus: Settings** opens the Control Center on a Settings tab that edits every Argus setting, Chat first, with a
search box that filters them. Toggles, dropdowns (with each option's description), text and number fields save to
your user settings as you change them. **Reset** removes your value, and a note shows when a workspace setting
overrides it. Object and list settings open `settings.json`; **Open in VS Code Settings** opens the standard
Settings UI filtered to Argus. Every setting is listed on the [Settings](../settings.md) page.
