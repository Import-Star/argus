---
title: Argus Desktop
nav_order: 4
---

# Argus Desktop

Argus Desktop is Argus as a standalone app, for people who don't use VS Code or want the board and chat in their own
window. It runs the same extension, chat and plugins, with a tab strip instead of the VS Code workbench, a small
editor, a terminal and a tray icon. It is the same version as the extension and is released together with it.

## Install

Download the file for your system from the [latest release](https://github.com/Import-Star/argus/releases/latest).

| System | File | Notes |
| --- | --- | --- |
| Windows 10 or 11 (x64) | `Argus-Desktop-Setup-X.Y.Z-x64.exe` | Installs for your user only, no administrator rights. |
| macOS (Apple silicon) | `Argus-Desktop-X.Y.Z-mac-arm64.dmg` | Drag it to Applications. |
| macOS (Intel) | `Argus-Desktop-X.Y.Z-mac-x64.dmg` | |
| Linux (x64) | `Argus-Desktop-X.Y.Z-linux-x86_64.AppImage` or `Argus-Desktop-X.Y.Z-linux-amd64.deb` | AppImage: `chmod +x` it, then run it. deb: `sudo apt install ./file.deb`. |

You also need [Node.js](https://nodejs.org) 24 or newer and [Claude Code](https://code.claude.com/docs/en/setup),
the same as for the extension: the session hook and the chat background process run on system Node.

### The installers are not signed yet

Argus Desktop is released unsigned for now, so your system warns about it. The file is the one the release workflow
built; check the release page for the version you expect.

- **Windows**: SmartScreen says "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **macOS**: Gatekeeper says the app can't be opened because the developer can't be verified. Open the app once, then open System
  Settings > Privacy & Security and choose **Open Anyway** at the bottom (on macOS 14 and earlier, right-click > **Open**
  also works). The app is not notarised.
- **Linux**: nothing is blocked. An AppImage needs `chmod +x Argus-Desktop-*.AppImage` first.

## Updates

Argus Desktop checks the GitHub releases of Import-Star/argus a minute after it starts and every four hours. It
downloads a newer version in the background and shows **Argus Desktop X.Y.Z is ready - Restart to update**; the same
action is in the Help menu (the app menu on macOS) and the tray menu. Turn the background check off with
`argus.desktop.updates.auto`; **Help > Check for Updates** always looks.

Chats are not cut off by an update. Before restarting, Argus asks the chat background process whether a chat is working:

- No chat is busy: it restarts and installs.
- A chat is busy: choose **Install when chats are idle** (Argus checks every 10 seconds and installs when all are idle),
  **Install now**, or cancel.
- The background process is an older version that can't say: **Install now** or cancel.
- The background process runs on the app's own program (Node 24 was missing) and still holds chats: **Install now**
  stops it and restarts those chats, so Argus asks first. With no chat open it installs straight away.

Normally the background process runs on your system Node from `~/.claude/argus/daemon`, not from the app, so VS Code
windows keep their chats while the app updates.

What you see without signing: on **Windows** an update installs, and the installer may show SmartScreen again. On
**macOS** an update can only install into a signed app, so an unsigned Argus Desktop does not download; it says
"A new version is available" and opens the release page, where you download the new `.dmg` yourself. On **Linux** an
AppImage replaces itself; a `.deb` asks for administrator rights.

## Folders

Each window works on one folder or on a **workspace** of several folders, like a VS Code window. The window title is
`<folder> - Argus Desktop` (`<name> (Workspace) - Argus Desktop` for a workspace), and the top of the sidebar shows the
folder's or workspace's name (**No folder** when there is none). The board in a window shows the sessions of its folders
(every folder of a workspace); a window with no folder shows every session.

- **Start screen.** A window with no folder opens on a **Welcome** tab: **Open Folder...**, **Open Workspace from File...**
  and a list of recent folders and workspace files, newest first. Click one to open it, use the buttons on its row to open it in a new window or take it off the list, and
  **Clear recent** empties the list. It is also reachable at any time from **Help > Welcome** or the palette command
  **Argus Desktop: Welcome**, and it works with the keyboard (Tab, Enter).
- **Folder menu.** Click the folder name at the top of the sidebar (or run **Argus Desktop: Switch Folder...**) for a menu:
  **Open Folder...**, **Open Workspace from File...**, **Add Folder to Workspace...**, **Save Workspace As...**,
  **Reveal in File Explorer** (Finder, File Manager) and **Close Folder** (**Close Workspace**) for what is open, the
  folders of a workspace (each with a button to remove it), then the recent folders and workspaces. **File > Open Folder...**
  (Ctrl/Cmd+Shift+O), **Open Workspace from File...**, **Open Recent**, **Add Folder to Workspace...**, **Save Workspace As...**
  and **Close Folder** do the same from the menu bar.
- **Which window opens it.** A window with no folder is reused. A folder that another window already has just brings that
  window forward. Otherwise Argus asks whether to use **This Window** or open a **New Window**; set
  `argus.desktop.openFolderIn` to `currentWindow` or `newWindow` to stop being asked. Ctrl/Cmd-click a recent folder (or use
  the new-window button on its row, or Ctrl/Cmd+Enter in the menu) to always get a new window.
- **Close Folder** turns the window into one with no folder (unsaved editor tabs are asked about first).

### Workspaces

A workspace is a window on several folders. The file format is VS Code's `.code-workspace`: JSON with comments allowed,
`{ "folders": [{ "path": "app", "name": "App" }, ...], "settings": { ... } }`, where a relative path is relative to the
folder the file is in. Files made by VS Code open here and the reverse. Remote folders (`vscode-remote://`: WSL, SSH, containers) are not opened by Argus Desktop but stay in the file, so sharing it with VS Code loses nothing. Add and Remove Folder leave a file that cannot be read or parsed untouched and show a notice.

- **Add Folder to Workspace...** (File menu, folder menu, palette) adds a folder (to a saved workspace file it is written relative to the file, such as `../web`, when on the same drive, as VS Code does). In a window with one folder (or none) it
  turns the window into an **Untitled (Workspace)** kept in the app data folder (`Workspaces/`): the window, its open tabs, its
  layout and its workspace state stay as they are. Closing an unsaved workspace asks whether to save it; without saving, the
  list of folders is forgotten (the folders themselves are never touched).
- **Save Workspace As...** writes a `.code-workspace` file (folders inside the file's folder as relative paths; for a saved workspace whose paths were relative, for an untitled one, and for a window with one folder, folders next to it are written relative too, such as `../app`). Copying a saved workspace copies the whole file, with its comments and its `settings`, `launch` and `extensions` keys, and rewrites only the folder list and moves the
  window to it. It also works on a window with one folder. The file is the window's identity from then on: the saved layout,
  workspace state and window position are filed under its path (case-folded on Windows and macOS), and a workspace file is
  never open in two windows (opening it again brings that window forward).
- **Open Workspace from File...** and the recent list open a workspace file, in this window or a new one, by the same rules
  as a folder. A folder in the file that no longer exists is left out and noted in the log; the file is not rewritten
  until you add or remove a folder.
- **Remove Folder from Workspace...** (palette, or the button next to a folder in the folder menu) takes a folder out of the
  file. Removing the last one closes the workspace.
- **Settings.** In a workspace the **workspace** scope is the file's `settings` key (edited key by key, so comments stay).
  A folder's own `.vscode/settings.json` is used for settings read for a file or folder in it (as in VS Code), and for a
  setting written to the *workspace folder* target. A window with one folder works exactly as before (`.vscode/settings.json`
  is the workspace scope). Edits to the workspace file or those settings files outside the app (folders added, renamed or
  removed, settings changed) are picked up while the window is open.
- Terminals and **Open File...** start in the first folder; **find files** (used by plugins) searches every folder.

## Go to File (Ctrl/Cmd+P)

**Ctrl+P** (Cmd+P on macOS), **File > Go to File...** or the palette's **Go to File...** opens a search over the files of
every folder of the window.

- **Matching.** Type part of a file name or path. The letters must appear in order; a name that matches whole or from the
  start ranks above one whose letters are spread, initials of words (`qo` for `quickOpen.tsx`) count, and the matched
  letters are highlighted. A query with `/` (`shell/main`) is matched against the whole path. Each row shows the file name
  and its folder; in a workspace with several folders the folder's name comes first (`work2/src`).
- **Line.** `name.ts:42` (also `name.ts:42:7`, `name.ts#42`, `name.ts(42)`) opens the file and puts the cursor on that line.
- **Empty box.** The files you opened lately (from here, **Open File...** or anywhere else) come first, newest first, then
  the other files. They are kept per folder or workspace and survive a restart.
- **Which files.** In a git repository: what `git ls-files` lists, tracked and untracked, without anything `.gitignore`
  hides. Elsewhere: every file except under `node_modules`, `.git`, `.hg`, `.svn`, `__pycache__` and similar folders. The list stops at
  50,000 files in all and the box says so.
- **Speed.** The list is built by the app, kept for the window and shown at once the next time; a new list is built on every
  open (a bar shows while it runs) and replaces the old one when ready, so a file you just made shows up without reopening.
- **No folder open.** The box shows a hint to open one (and the recently opened files).

Ctrl+P works inside a terminal too (the app keeps it, as VS Code does; the up arrow is "previous command" there).

## Explorer (the file tree in the sidebar)

The sidebar has an **Explorer** section under the folder name, above the Argus views (stacked sections, like VS Code: the
Argus sessions tree stays below it). Click the **Explorer** title to fold the section away; its open or closed state and
which folders are open are kept per folder or workspace and come back after a restart.

- **Roots.** A window with one folder shows that folder's children at the top level. A workspace shows one root row per
  folder; a folder added to the window later opens its root, and the roots already there keep their open folders and state. A window with no folder shows an **Open Folder** button.
- **Tree.** Folders first, then files, each sorted without regard to case (`file2` before `file10`). A folder's contents are
  read when you first open it, not before. Click a folder to open or close it, click a file to open it in an editor tab.
  The file of the active editor tab is selected and its folders are opened, so you always see where it is.
- **Hidden and dimmed.** What `argus.desktop.explorer.exclude` lists is hidden: `.git`, `.hg`, `.svn`, `.DS_Store`,
  `Thumbs.db` and `node_modules` by default (globs on the path under the folder, e.g. `**/dist`; an empty list hides nothing). Files
  that `.gitignore` ignores are **shown dimmed**, not hidden, in a git repository (the tooltip says so).
- **Live.** The folders you have open are watched, and files created, deleted or renamed in them, by the app or any other program,
  appear after a moment. On Windows and macOS one recursive watcher per workspace folder serves all open folders (a watcher on each
  open folder would stop git, a shell or an agent from renaming a parent of them on Windows); on Linux each open folder has its own.
  A folder you collapse is not watched, so it is listed again when you open it. Folding the Explorer section keeps it folded; a click
  on a file opens it but leaves the keyboard in the tree (F2, Delete or Cmd+Backspace on macOS), Enter moves into the editor. Renaming a file or folder moves
  the editor tabs that have it open to the new path (a tab with unsaved changes stays, with a warning).
- **Menu (right-click).** New File..., New Folder..., Reveal in File Explorer (Finder; Open Containing Folder on Linux), Open in
  Terminal, Copy Path, Copy Relative Path, Rename... and Delete. New and Rename type the name in the tree; an invalid name
  (empty, a `/`, reserved characters, a name that exists) keeps the box open or is refused with a message. A new file opens in the
  editor. Delete asks first and moves the file or folder to the Recycle Bin or Trash. A window's own folders can't be renamed or deleted.
- **Keys.** Arrows move (Right opens a folder or steps into it, Left closes it or steps to its parent), Home and End, Enter
  opens a file or toggles a folder, **F2** renames, **Delete** deletes (Cmd+Backspace on macOS). The section's buttons: New File, New Folder, Refresh, Collapse All.
- **Limit.** Deleting a file that is open in an editor tab does not close the tab; a renamed file's tab follows it unless it has unsaved changes.

## Themes

Argus Desktop follows the OS with Dark Modern or Light Modern. **Argus Desktop: Change Theme...** in the command
palette offers 462 built-in colour themes, from
[iTerm2-Color-Schemes](https://github.com/mbadolato/iTerm2-Color-Schemes): arrow through the list to preview one,
Enter keeps it, Escape goes back. A theme colours the whole app: the board and chats, plugin pages, the editor and
the terminals. Text is darkened or lightened where a theme's own colour would be hard to read on a panel; terminals
use the theme's colours unchanged. It is saved as `argus.desktop.theme`; choose **System** to follow the OS again.

## Sidebar

Drag the sidebar's right edge to resize it (or focus the edge and use the arrow keys); double-click it for the default
width. Each window remembers its width. **Ctrl/Cmd+B** hides and shows the sidebar.

## Terminal panel

Terminals live in a panel under the editor area, like VS Code, not in the tab strip.

- **Show and hide.** **Ctrl+`** (also on macOS: the Control key, not Cmd) toggles the panel; with no terminal yet it starts one.
  **View > Terminal** and the terminal button at the left of the status bar do the same. **Ctrl+Shift+`** or **Terminal > New
  Terminal** starts another terminal; **Terminal > Kill Terminal** and **Clear Terminal** act on the active one.
- **The panel.** A list of the terminals at the top (click to switch; middle-click kills), then buttons: **+** (new), clear, the
  bin (kill), maximise (the panel takes the whole editor space; click again to restore) and close (hides the panel; the shells
  keep running). Drag the line above the panel, or focus it and press Up and Down, to change its height. Killing the last terminal
  closes the panel. A shell that ends with an error code keeps its entry (struck through) so you can read the output.
- **Where a terminal starts.** In the first folder of the window, or the folder you chose: Explorer > **Open in Terminal**.
  Terminals an extension or plugin creates (`createTerminal`, for example the Docker tab's Shell) show in the panel, and
  `terminal.show()` opens the panel.
- **Remembered.** Whether the panel is open and its height are kept per folder or workspace. The shells are not restored
  after a restart (as in VS Code), so a panel that was open comes back empty with a **New Terminal** button.
- **Not here.** Moving a terminal into the editor area and split terminals. Terminals are not editor tabs.
- **Keys.** While a terminal has the focus the shell gets the keys (Ctrl+W deletes a word), except Ctrl+`, Ctrl+P and the
  shortcuts with Shift.

## Where things are

- **App data** (windows, layout, settings, logs, plugin state): `%APPDATA%\Argus Desktop` on Windows,
  `~/Library/Application Support/Argus Desktop` on macOS, `~/.config/Argus Desktop` on Linux. Settings are in
  `settings.json` there; logs are in `logs/`; the recent folders and workspace files are `recentFolders.json`, untitled workspaces are in `Workspaces/`.
- **Shared with VS Code**: `~/.claude/argus` (sessions, the Claude Code hook, the chat background process) and
  `~/.claude/settings.json` (the hook entries). Sessions started anywhere show on every Argus board. If VS Code's Argus already runs the background process, the app uses it; the
  newest build of Argus wins, as between VS Code windows. Each app records itself in `~/.claude/argus/hosts`, and the
  hooks stay until the last one is uninstalled.
- **Plugins**: the same folder as the extension, `~/.claude/argus/plugins`. Install them from the **Plugins** tab.

## Settings import from VS Code

On the first start Argus Desktop asks once whether to copy your `argus.*` settings from VS Code's user settings
(`Code` and `Code - Insiders`). Choose **Import** or **No thanks**. Your VS Code file is only read.

## Uninstalling

Uninstall like any app (Windows: Settings > Apps; macOS: delete from Applications; Linux: delete the AppImage or
remove the package with your package manager). The app data folder above is kept, so a reinstall finds your layout and settings;
delete it to remove them. The hook entries in `~/.claude/settings.json` are removed when the last Argus app (this one,
VS Code or another) is gone, and session records under `~/.claude/argus/sessions` are always kept.

## Troubleshooting

- **The app won't open on macOS or Windows**: see "not signed yet" above.
- **No sessions appear / the hook is missing**: run **Argus: Set Up Session Tracking** from the command palette
  (Ctrl/Cmd+Shift+P). `node --version` must be 24 or newer in a fresh terminal.
- **Chats restart after an update or say the background process stopped**: that happens when it ran on the app's own
  program. Install Node 24 so it runs on system Node.
- **A feature says "is not available in Argus Desktop"**: the VS Code API the feature uses isn't built into the app yet.
  The message is also in the Logs tab and `logs/`.
- **Behind a company proxy that inspects TLS**: the app trusts the certificates in your system's store as well as
  Node's own, so plan usage and other requests work without `NODE_EXTRA_CA_CERTS`.
- **Logs**: the **Logs** tab in the window, or the `logs` folder in the app data folder.
- **Terminal doesn't open**: the terminal uses a native module that ships with the app; reinstall the app if its files
  are damaged. Set `argus.desktop.terminal.shell` to choose another shell.

## Environment variables

These are for tests and unusual setups; you never need them in normal use.

| Variable | Effect |
| --- | --- |
| `ARGUS_DESKTOP_NO_OS_INTEGRATION=1` | Skips `argus://` link registration, login items, and every update check and download, even in an installed app. |
| `ARGUS_DESKTOP_USER_DATA` | Use this folder for the app data instead of the default one. |
| `ARGUS_DESKTOP_NO_NOTIFICATIONS=1` | No OS notifications. |
| `ARGUS_DESKTOP_DEVTOOLS=1` | Open DevTools for the window. |
| `ARGUS_CHAT_SOCKET` | A private chat background-process pipe or socket, so a trial run never meets your real chats. |
| `ARGUS_DESKTOP_UPDATE_DELAY_MS`, `ARGUS_DESKTOP_UPDATE_URL`, `ARGUS_DESKTOP_UPDATE_DRY_INSTALL=1`, `ARGUS_DESKTOP_EVENT_PROBE=1` | Test hooks for a build run from source. The update ones are ignored in an installed app. |
