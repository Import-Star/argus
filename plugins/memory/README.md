# Memory

A **Memory** tab for [Argus](https://github.com/Import-Star/argus) that shows Claude Code's auto memory: the
`~/.claude/projects/<project>/memory/` folder of one project, where Claude saves what it learns between sessions.

- Pick a project, filter its memories by text or type, and see when each changed.
- **Edit** (or click a row) opens the memory in the editor. **Delete** removes it and its line in `MEMORY.md`.
- Problems in the `MEMORY.md` index are listed at the top, and counted on the tab's badge:
  - a line links to a file that doesn't exist (**Remove from index** drops the line),
  - a memory file isn't linked from the index, so Claude won't know to read it,
  - the index is over 200 lines or 25KB. Claude Code only loads that much at session start and drops the rest.

The tab opens on the project for this window's folder, and remembers the one you pick.

## Install

Open the **Plugins** tab in Argus and click **Install** next to Memory. To run it from this repo instead:
`npm install && npm run build` in this folder, then add the folder to `argus.plugins.paths` and run
**Argus: Reload Plugins**.

## Settings

Under `argus.plugins.config.memory`:

| Key | Default | Description |
| --- | --- | --- |
| `projectsDir` | `""` | The folder that holds Claude Code's project folders. Empty uses `$CLAUDE_CONFIG_DIR/projects`, or `~/.claude/projects` when that isn't set. `~` is expanded. |

A memory folder moved with Claude Code's `autoMemoryDirectory` setting isn't shown.

## Files and network

Reads `.md` files in each project's `memory/` folder and the first 64KB of one transcript per project, to show the
folder Claude Code ran in. Writes only when you delete a memory or remove an index line. No network calls.

## Commands

- **Argus: Open Memory** opens the tab.
