import { post, useSession } from "../store";
import { Composer } from "./Composer";
import { StatusPill } from "./Header";
import { Icon } from "./Icon";
import { Transcript } from "./Transcript";

// A project thread shown beside its conversation, so the conversation stays on screen.
export function ThreadPane({ conversationId, sessionId }: { conversationId: string; sessionId: string }) {
  const { meta } = useSession(sessionId);
  const { overview } = useSession(conversationId);
  const row = overview?.groups.flatMap((group) => group.threads).find((thread) => thread.sessionId === sessionId);
  const title = meta?.title || row?.title || "Untitled chat";
  const close = () => post({ type: "showBeside", sessionId: conversationId });
  return (
    <section class="chat-beside" aria-label={`Thread ${title}`}>
      <header class="beside-head">
        <span class="beside-title" title={title}>
          {title}
        </span>
        {row?.reason === "interrupted" && meta?.status === "idle" && <span class="muted">Interrupted</span>}
        {meta && <StatusPill status={meta.status} since={meta.statusSince} error={meta.error} />}
        <button
          type="button"
          class="ghost hdr-icon"
          aria-label="Open thread in its own tab"
          title="Open in its own tab"
          onClick={() => {
            post({ type: "openSession", sessionId });
            close();
          }}
        >
          <Icon d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />
        </button>
        <button type="button" class="ghost hdr-icon" aria-label="Close thread" title="Close thread" onClick={close}>
          <Icon d="M6 6l12 12M18 6L6 18" />
        </button>
      </header>
      <Transcript sessionId={sessionId} />
      <Composer key={sessionId} sessionId={sessionId} />
    </section>
  );
}
