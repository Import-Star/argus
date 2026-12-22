---
title: Privacy and files
nav_order: 8
---

# Privacy and files

Argus keeps your work on this machine. Release builds send anonymous usage counts to Import Star's PostHog (EU cloud), so we can see how many people use Argus and which commands they run: an event once a day that Argus is in use, one when it is installed or updated, and one each time you run an Argus command, with that command's name. Each event carries the Argus, editor and OS versions, whether you work locally or remotely, and VS Code's random machine ID; PostHog discards your IP address and keeps no profile for you. Never file names, paths, prompts, code or session content. Nothing is sent when VS Code's `telemetry.telemetryLevel` is `off` or `argus.telemetry.enabled` is off, and a build from source never sends anything.

| Path | Purpose |
| --- | --- |
| `~/.claude/settings.json` | "Set Up Session Tracking" adds hook entries; "Remove Session Tracking" removes them. A `.bak` copy is written first. |
| `~/.claude/argus/session-tracker.ts` | The hook script, copied out of the extension so updates never break the path in settings. Argus replaces it with its own version on startup once tracking is set up, unless a newer Argus wrote it (`~/.claude/argus/package.json` records the version). |
| `~/.claude/argus/plugins/` | Plugin folders, loaded on startup. Argus also writes `argus.d.ts` and `argus-webview.d.ts` here for plugin authors. |
| `~/.claude/argus/sessions/<id>.json` | One record per session, written by the hook on SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PermissionRequest, Notification, Stop, SubagentStart, SubagentStop and SessionEnd. It holds prompt snippets, the last assistant message and any pending tool command in plain text. Deleted `argus.sessions.retentionDays` days after the session is archived, once it is closed; kept while it isn't archived. |
| `~/.claude/argus/sessions/<id>.prs` | The URLs of PRs that a session's sub-agents and workflow agents opened, one per line. The board shows them on the session's card. Deleted with the record. |
| `~/.claude/argus/sessions/<id>.pr-branches` | The folder and branch of each `gh pr create` whose output had no PR URL (e.g. piped through `tail`), one JSON line each. Argus looks the PR up with `gh pr list` and adds it to `<id>.prs`. Deleted with the record. |
| `~/.claude/argus/prs.json` | The last synced state of each linked PR (title, state, checks, review decision, reviewers, unresolved comment count), so cards show it on startup before the first `gh` lookup finishes. |
| `~/.claude/argus/projects/<id>/` | One folder per project: `project.json` (name, goal, folders, models, effort, permission mode, paused), `instructions.md`, `memory/` (notes Claude writes for the project) and `threads/<sessionId>.json` (which chats belong to it, with each chat's title, folder, model, effort and whether it was moved in). Instructions and notes are sent to Claude in the system prompt of the project's chats. |
| `~/.claude/argus/chat.sock` | Local socket the chat background process listens on (macOS and Linux). Windows uses a named pipe instead. |
| `~/.claude/argus/chat-daemon.json` | Random token that windows send to connect to the chat background process. Readable only by your user. |
| `~/.claude/argus/chat-daemon.log` | Log of the chat background process. |
| `~/.claude/argus/pr-activity.json` | With `argus.chat.prActivity` on: the ids of the PR comments each chat was already sent and whether its PR was conflicting, so a sync or reload doesn't send them again. Entries no sync has used for 30 days are dropped. |
| `~/.claude/argus/chat-daemon-newest.json` | Path of the newest chat background process script that has run, so a window on an older Argus version starts that one. |
| `~/.claude/sessions/<pid>.json` | Claude Code's own registry of open sessions (read only). |
| `~/.claude/projects/**/*.jsonl` | Claude Code's session and sub-agent transcripts (read only), for token use and search. Only new lines are read, kept in memory and never written anywhere. |
| `~/.claude/projects/**/subagents/agent-*.meta.json` | Claude Code's note on each sub-agent (read only): its description, type, model, worktree and branch, and whether it has finished. Read for open sessions, to show their background agents. |
| `~/.claude/.credentials.json` | Claude Code sign-in (read only, while `argus.usage.enabled` is on, which is the default). Sent only to the Anthropic usage endpoint. |

Network use: the usage counts above, sent to `eu.i.posthog.com` about once a minute while there are any; Argus Desktop (not the extension) asks the GitHub releases of Import-Star/argus for a newer version a minute after it starts and every 4 hours (`argus.desktop.updates.auto`), and downloads it from there; `gh` calls to GitHub for PR state, PR diffs, the PR of a branch whose `gh pr create` output had no URL and, with `argus.chat.prActivity` on, the recent comments of open PRs that changed since the last sync, using your existing `gh` login, and the Claude plan
usage call above, and a request to `downloads.claude.ai` for the newest Claude Code version at startup and every 4
hours. **Install or Update Claude Code** runs Anthropic's installer (claude.ai) and `claude update` in a terminal you can see, when you ask. Argus chat talks to its background process over a local socket, which makes no network calls. A chat widget may load scripts from cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com or cdn.tailwindcss.com. The **Plugins** tab fetches the marketplace file (`argus.plugins.marketplaceUrl`, raw.githubusercontent.com by default) when you open it or click **Check for updates**, and downloads a plugin's archive from the URL in that file when you install or update it. A plugin may make its own network calls; see its README.
