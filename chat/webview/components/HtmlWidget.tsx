import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { MAX_WIDGET_HEIGHT, WIDGET_SCRIPT_HOSTS } from "../../../src/chat/protocol";
import { widgetSrcdoc } from "../htmlWidget";
import { codeBlock } from "../markdown";
import { nonce } from "../nonce";
import { post, setUi } from "../store";
import type { Item } from "../transcript";
import "./htmlWidget.css";

function themeVars(): string {
  const computed = getComputedStyle(document.documentElement);
  return [...computed].filter((name) => name.startsWith("--vscode-")).map((name) => `${name}:${computed.getPropertyValue(name)}`).join(";");
}

// A widget taller than the chat doesn't scroll itself, so a #link inside it has to scroll the transcript instead.
function scrollChatTo(frame: HTMLIFrameElement, top: number): void {
  let scroller = frame.parentElement;
  while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) {
    scroller = scroller.parentElement;
  }
  if (!scroller) {
    return;
  }
  const view = scroller.getBoundingClientRect();
  const target = frame.getBoundingClientRect().top + top;
  if (target < view.top || target > view.bottom - 40) {
    scroller.scrollTop += target - view.top - 8;
  }
}

export function HtmlWidget({ item, sessionId }: { item: Extract<Item, { kind: "html" }>; sessionId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const [source, setSource] = useState(false);
  const [full, setFull] = useState(false);
  const loaded = useRef(false);
  const sent = useRef(0);
  const srcdoc = useMemo(() => widgetSrcdoc(item.html, nonce, WIDGET_SCRIPT_HOSTS, themeVars(), getComputedStyle(document.body).colorScheme || "normal"), [item.html]);

  const sendUpdates = () => {
    const target = frame.current?.contentWindow;
    if (!loaded.current || !target) {
      return;
    }
    for (const data of item.updates.slice(sent.current)) {
      target.postMessage({ argusUpdate: data }, "*");
    }
    sent.current = item.updates.length;
  };
  useEffect(() => {
    loaded.current = false;
  }, [srcdoc]);
  useEffect(sendUpdates, [item.updates.length]);

  useEffect(() => {
    if (!full) {
      return;
    }
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setFull(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) {
        return;
      }
      const data = event.data as { argusWidget?: string; height?: unknown; top?: unknown; text?: unknown; append?: unknown; url?: unknown } | null;
      if (data?.argusWidget === "height" && typeof data.height === "number") {
        setHeight(Math.min(data.height, item.maxHeight ?? MAX_WIDGET_HEIGHT));
      } else if (data?.argusWidget === "escape") {
        setFull(false);
      } else if (data?.argusWidget === "scroll" && typeof data.top === "number") {
        scrollChatTo(frame.current, data.top);
      } else if (data?.argusWidget === "send" && typeof data.text === "string") {
        const current = data.append === true ? (document.getElementById(`cmp-${sessionId}`) as HTMLTextAreaElement | null)?.value : "";
        setUi(sessionId, { draft: current ? `${current}\n${data.text}` : data.text });
      } else if (data?.argusWidget === "open" && typeof data.url === "string" && /^https?:/i.test(data.url)) {
        post({ type: "openUrl", url: data.url });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [sessionId, item.maxHeight]);

  return (
    <div class={`tr-card html-widget${full ? " full" : ""}`}>
      <div class="tr-head">
        <span class="mono">{item.title || "Widget"}</span>
        <span class="tr-spacer" />
        <button type="button" onClick={() => setFull(!full)}>
          {full ? "Exit full screen" : "Full screen"}
        </button>
        <button type="button" onClick={() => setSource(!source)}>
          {source ? "Show widget" : "Show source"}
        </button>
      </div>
      <iframe
        ref={frame}
        title={item.title || "Widget"}
        sandbox="allow-scripts"
        srcdoc={srcdoc}
        style={full ? undefined : { height: `${height}px` }}
        hidden={source}
        onLoad={() => {
          loaded.current = true;
          sent.current = 0;
          sendUpdates();
        }}
      />
      {source && <div class="html-widget-source" dangerouslySetInnerHTML={{ __html: codeBlock(item.html, "html") }} />}
    </div>
  );
}
