import { useState } from "preact/hooks";
import { EFFORT_LEVELS, PERMISSION_MODE_CHOICES, type ProjectAction, type ProjectOverview, type ProjectThreadRow } from "../../../src/chat/protocol";
import { post, setUi, useSession, useStore, type State } from "../store";
import { DetailsPane } from "./DetailsPane";
import { basename, formatAge, prLabel, useNow } from "./Header";
import { Pick } from "./Pick";
import "./overview.css";

type Tab = NonNullable<ReturnType<typeof useSession>["ui"]["overviewTab"]>;

const TABS: { id: Tab; label: string }[] = [
  { id: "threads", label: "Threads" },
  { id: "context", label: "Context" },
  { id: "settings", label: "Settings" },
  { id: "details", label: "Details" }
];

const DEFAULT = { value: "", label: "Your default" };
const EFFORTS = [DEFAULT, ...EFFORT_LEVELS.map((value) => ({ value, label: value }))];
const MODES = [DEFAULT, ...PERMISSION_MODE_CHOICES];

// The thread open beside the conversation, when the conversation has its own tab.
const selectBeside = (state: State) => (state.view === "single" ? state.sessionIds[1] : undefined);

function ThreadItem({ sessionId, thread, now, shown }: { sessionId: string; thread: ProjectThreadRow; now: number; shown: boolean }) {
  const archived = thread.column === "archived";
  const state = thread.reason || (thread.column === "working" ? "working…" : "");
  const open = () => post({ type: "showBeside", sessionId, threadId: shown ? undefined : thread.sessionId });
  return (
    <article class={`ov-row ov-col-${thread.column}${shown ? " ov-shown" : ""}`} aria-current={shown} onClick={open}>
      <div class="ov-line">
        <button type="button" class="ghost ov-title" title={thread.title}>
          {thread.title}
        </button>
        <span class="muted mono">{formatAge(thread.since, now)}</span>
        <button
          type="button"
          class="det-diff"
          aria-label={`${archived ? "Unarchive" : "Resolve"} ${thread.title}`}
          onClick={(event) => {
            event.stopPropagation();
            post({ type: "threadArchived", threadId: thread.sessionId, archived: !archived });
          }}
        >
          {archived ? "unarchive" : "resolve"}
        </button>
      </div>
      <div class="muted mono ov-where" title={thread.where}>
        {state && <span class="ov-state">{state} · </span>}
        {thread.where}
      </div>
      {thread.lastMessage && <div class="muted det-note ov-last">{thread.lastMessage.replace(/\*\*|__|`|^#+\s*/g, "")}</div>}
      {thread.prs.length > 0 && (
        <div class="ov-chips">
          {thread.prs.map((pr) => (
            <button
              type="button"
              key={pr.key}
              class={`det-chip det-chip-${pr.isDraft ? "draft" : pr.state.toLowerCase()}`}
              title={pr.url}
              onClick={(event) => {
                event.stopPropagation();
                post({ type: "openUrl", url: pr.url });
              }}
            >
              {prLabel(pr)}
              {pr.isDraft ? " · draft" : ` · ${pr.state.toLowerCase()}`}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

function Threads({ sessionId, overview }: { sessionId: string; overview: ProjectOverview }) {
  const now = useNow();
  const beside = useStore(selectBeside);
  if (overview.groups.length === 0) {
    return <div class="muted det-note">No threads yet. Claude starts them when you hand it work.</div>;
  }
  return (
    <>
      {overview.groups.map((group) => (
        <section class="det-section" key={group.id}>
          <h2 class="section-label">
            {group.label} <span class="ov-count">{group.threads.length}</span>
          </h2>
          {group.threads.map((thread) => (
            <ThreadItem key={thread.sessionId} sessionId={sessionId} thread={thread} now={now} shown={thread.sessionId === beside} />
          ))}
        </section>
      ))}
    </>
  );
}

function Context({ sessionId, overview }: { sessionId: string; overview: ProjectOverview }) {
  const { instructions } = overview;
  const openFile = (path: string) => post({ type: "openFile", sessionId, path });
  return (
    <>
      <section class="det-section">
        <h2 class="section-label">Goal</h2>
        {overview.goal ? <div>{overview.goal}</div> : <div class="muted det-note">No goal set.</div>}
      </section>
      <section class="det-section">
        <h2 class="section-label">Folders</h2>
        {overview.folders.length > 0 ? (
          overview.folders.map((folder) => (
            <div class="mono det-wrap" key={folder} title={folder}>
              {basename(folder)}
              <div class="muted det-note">{folder}</div>
            </div>
          ))
        ) : (
          <div class="muted det-note">None: chats start in your workspace folder.</div>
        )}
      </section>
      <section class="det-section">
        <h2 class="section-label">Instructions</h2>
        {instructions.chars > 0 ? (
          <button type="button" class="ghost det-file" title={instructions.path} onClick={() => openFile(instructions.path)}>
            <span class="det-path">instructions.md</span>
            <span class={`det-id mono${instructions.chars > instructions.max ? " ov-over" : ""}`} title={instructions.chars > instructions.max ? "Only the first characters reach Claude" : undefined}>
              {instructions.chars.toLocaleString()} / {instructions.max.toLocaleString()}
            </span>
          </button>
        ) : (
          <div class="muted det-note">None yet. Argus: Edit Project Instructions creates the file.</div>
        )}
      </section>
      <section class="det-section">
        <h2 class="section-label">Notes · {overview.notes.length}</h2>
        {overview.notes.length > 0 ? (
          overview.notes.map((note) => (
            <button type="button" class="ghost det-file mono" key={note.path} title={note.path} onClick={() => openFile(note.path)}>
              <span class="det-path">{note.name}</span>
            </button>
          ))
        ) : (
          <div class="muted det-note">No notes yet. Claude saves what every chat should know here.</div>
        )}
      </section>
    </>
  );
}

function Settings({ overview }: { overview: ProjectOverview }) {
  const { projectId: id, settings } = overview;
  const saved = {
    name: overview.name,
    goal: overview.goal,
    conversationModel: settings.conversationModel ?? "",
    threadModel: settings.threadModel ?? "",
    threadEffort: settings.threadEffort ?? "",
    threadPermissionMode: settings.threadPermissionMode ?? ""
  };
  const signature = JSON.stringify([id, saved]);
  // What was typed over one set of saved values: a save comes back as new saved values, which drops it.
  const [draft, setDraft] = useState<{ over: string; typed: Partial<typeof saved> }>({ over: signature, typed: {} });
  const typed = draft.over === signature ? draft.typed : {};
  const values = { ...saved, ...typed };
  const set = (name: keyof typeof saved, value: string) => setDraft({ over: signature, typed: { ...typed, [name]: value } });
  const act = (action: ProjectAction) => post({ type: "projectAction", action });
  const field = (name: keyof typeof saved, label: string, placeholder?: string) => (
    <label class="ov-field">
      <span class="muted">{label}</span>
      <input type="text" value={values[name]} placeholder={placeholder} onInput={(event) => set(name, event.currentTarget.value)} />
    </label>
  );
  const pick = (name: keyof typeof saved, label: string, options: { value: string; label: string }[]) => (
    <div class="det-row det-select">
      <span class="muted">{label}</span>
      <Pick label={label} value={values[name]} options={options} onChange={(value) => set(name, value)} />
    </div>
  );
  return (
    <>
      <section class="det-section">
        {field("name", "Name")}
        {field("goal", "Goal", "What the project is for")}
        {field("conversationModel", "Conversation model", "Your default")}
        {field("threadModel", "Thread model", "Your default")}
        {pick("threadEffort", "Thread effort", EFFORTS)}
        {pick("threadPermissionMode", "Thread permission mode", MODES)}
        <div class="muted det-note">Your default lets threads edit files and run commands without asking, unless Claude Code's settings say otherwise. A thread that needs approval waits under Waiting on you.</div>
        <div>
          <button type="button" class="primary det-diff" disabled={JSON.stringify([id, values]) === signature} onClick={() => act({ type: "saveProject", id, fields: values })}>
            Save
          </button>
        </div>
      </section>
      <section class="det-section">
        <h2 class="section-label">Folders</h2>
        {overview.folders.length > 0 ? (
          overview.folders.map((folder) => (
            <div class="ov-folder" key={folder}>
              <span class="mono det-wrap" title={folder}>
                {folder}
              </span>
              <button type="button" class="det-diff" aria-label={`Remove ${folder}`} onClick={() => act({ type: "removeFolder", id, folder })}>
                remove
              </button>
            </div>
          ))
        ) : (
          <div class="muted det-note">None: chats start in your workspace folder.</div>
        )}
        <label class="ov-check">
          <input type="checkbox" checked={settings.worktrees} onChange={(event) => act({ type: "setWorktrees", id, on: event.currentTarget.checked })} />
          Worktree per thread
        </label>
        <div class="ov-actions">
          <button type="button" class="det-diff" onClick={() => act({ type: "addFolder", id })}>
            Add folder
          </button>
          <button type="button" class="det-diff" onClick={() => act({ type: "editInstructions", id })}>
            Edit instructions
          </button>
          <button type="button" class="det-diff" onClick={() => act({ type: "openNotes", id })}>
            Open notes
          </button>
        </div>
      </section>
      <section class="det-section">
        <h2 class="section-label">Project</h2>
        <div class="ov-actions">
          <button type="button" class="det-diff" onClick={() => act({ type: "newChat", id })}>
            New chat
          </button>
          <button type="button" class="det-diff" onClick={() => act({ type: "setPaused", id, paused: !settings.paused })}>
            {settings.paused ? "Resume" : "Pause"}
          </button>
          <button type="button" class="det-diff" onClick={() => act({ type: "archiveProject", id, archived: !settings.archived })}>
            {settings.archived ? "Unarchive" : "Archive"}
          </button>
          <button type="button" class="det-diff" onClick={() => act({ type: "deleteProject", id })}>
            Delete
          </button>
        </div>
      </section>
    </>
  );
}

export function OverviewPane({ sessionId, overview }: { sessionId: string; overview: ProjectOverview }) {
  const { ui } = useSession(sessionId);
  const tab = ui.overviewTab ?? "threads";
  return (
    <>
      <div class="ov-bar">
        <div class="review-tabs ov-tabs" role="tablist" aria-label="Overview">
          {TABS.map((item) => (
            <button type="button" key={item.id} role="tab" aria-selected={item.id === tab} onClick={() => setUi(sessionId, { overviewTab: item.id })}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      {tab === "details" ? (
        <DetailsPane sessionId={sessionId} />
      ) : (
        <div class="det" role="region" aria-label={`Project ${tab}`}>
          {tab === "threads" ? <Threads sessionId={sessionId} overview={overview} /> : tab === "context" ? <Context sessionId={sessionId} overview={overview} /> : <Settings overview={overview} />}
        </div>
      )}
    </>
  );
}
