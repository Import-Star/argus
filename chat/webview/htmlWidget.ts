const BRIDGE = `(function(){var updates=[],handlers=[];
window.argus={send:function(text,options){parent.postMessage({argusWidget:"send",text:String(text),append:!!(options&&options.append)},"*")},onUpdate:function(fn){handlers.push(fn);updates.forEach(function(d){fn(d)})}};
addEventListener("message",function(e){if(e.source!==parent||!e.data||typeof e.data!=="object"||!("argusUpdate" in e.data))return;updates.push(e.data.argusUpdate);handlers.forEach(function(fn){fn(e.data.argusUpdate)})});
addEventListener("keydown",function(e){if(e.key==="Escape")parent.postMessage({argusWidget:"escape"},"*")})})();
addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a)return;e.preventDefault();var h=a.getAttribute("href");if(h.charAt(0)!=="#"){parent.postMessage({argusWidget:"open",url:a.href},"*");return}var t=document.getElementById(decodeURIComponent(h.slice(1)));if(t){document.scrollingElement.scrollTop+=t.getBoundingClientRect().top;parent.postMessage({argusWidget:"scroll",top:t.getBoundingClientRect().top},"*")}},true);
addEventListener("DOMContentLoaded",function(){new ResizeObserver(function(){parent.postMessage({argusWidget:"height",height:Math.ceil(document.body.getBoundingClientRect().height)},"*")}).observe(document.body)});`;

// The frame inherits the chat's CSP, so scripts need its nonce. Its own policy then limits scripts to the CDN hosts
// and drops the chat's https images, which a widget could use to send data out.
export function widgetSrcdoc(html: string, nonce: string, scriptHosts: string[], cssVars: string, colorScheme: string): string {
  const policy = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline' ${scriptHosts.join(" ")}`;
  const style = `:root{${cssVars};color-scheme:${colorScheme}}body{margin:0;padding:8px;background:transparent;color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size)}a{color:var(--vscode-textLink-foreground)}a:hover{color:var(--vscode-textLink-activeForeground)}`;
  const body = html.replace(/^\s*<!doctype[^>]*>/i, "").replace(/<script\b/gi, `<script nonce="${nonce}"`);
  return `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${style}</style><script nonce="${nonce}">${BRIDGE}</script>${body}`;
}

export interface WidgetCard {
  kind: "html";
  id: string;
  title: string;
  html: string;
  maxHeight?: number;
  updates: unknown[];
}

// show_html with an id that's already on screen redraws that card in place; update_html adds data for it to replay.
export function widgetCall(cards: Map<string, WidgetCard>, toolUseId: string, update: boolean, input: Record<string, unknown>): WidgetCard | undefined {
  const key = typeof input.id === "string" ? input.id : "";
  const known = key ? cards.get(key) : undefined;
  if (update) {
    known?.updates.push(input.data);
    return undefined;
  }
  const fields = { title: typeof input.title === "string" ? input.title : "", html: typeof input.html === "string" ? input.html : "", maxHeight: typeof input.maxHeight === "number" ? input.maxHeight : undefined, updates: [] };
  if (known) {
    Object.assign(known, fields);
    return undefined;
  }
  const card: WidgetCard = { kind: "html", id: toolUseId, ...fields };
  if (key) {
    cards.set(key, card);
  }
  return card;
}
