import type { ProjectOverview, ProjectThreadRow } from "../../../src/chat/protocol";
import { post, setUi, useSession } from "../store";
import { DetailsPane } from "./DetailsPane";
import { basename, formatAge, prLabel, useNow } from "./Header";
import "./overview.css";

type Tab = NonNullable<ReturnType<typeof useSession>["ui"]["overviewTab"]>;

const TABS: { id: Tab; label: string }[] = [
  { id: "threads", label: "Threads" },
  { id: "context", label: "Context" },
  { id: "details", label: "Details" }
];

function ThreadItem({ thread, now }: { thread: ProjectThreadRow; now: number }) {
  const archived = thread.column === "archived";
  const state = thread.reason || (thread.column === "working" ? "working…" : "");
  const open = () => post({ type: "openSession", sessionId: thread.sessionId });
  return (
    <article class={`ov-row ov-col-${thread.column}`} onClick={open}>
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

function Threads({ overview }: { overview: ProjectOverview }) {
  const now = useNow();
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
            <ThreadItem key={thread.sessionId} thread={thread} now={now} />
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
      <div>
        <button type="button" class="det-diff" onClick={() => post({ type: "openProjectSettings", projectId: overview.projectId })}>
          Project settings
        </button>
      </div>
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
        <div class="det" role="region" aria-label={tab === "threads" ? "Project threads" : "Project context"}>
          {tab === "threads" ? <Threads overview={overview} /> : <Context sessionId={sessionId} overview={overview} />}
        </div>
      )}
    </>
  );
}
