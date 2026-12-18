import type { HostMessage } from "../../src/chat/protocol";
import "./theme-vscode.css";
// Before search.css: the chat's styles load in the same order as before it became a package.
import { mountChat } from "./mount";
import "../../media/search.js";
import "../../media/search.css";
import { onExtensionMessage } from "./extensions";
import { startMermaid } from "./mermaid";
import { post } from "./store";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; setState(state: unknown): void };
const vscodeApi = acquireVsCodeApi();

const chat = mountChat(document.getElementById("root")!, {
  host: { post: (message) => vscodeApi.postMessage(message), saveState: (state) => vscodeApi.setState(state) }
});
window.argusSearch.init(post);
window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  if (event.data.type === "extension") {
    onExtensionMessage(event.data.id, event.data.message);
  } else if (!window.argusSearch.onMessage(event.data)) {
    chat.receive(event.data);
  }
});
// Plugin chat extension scripts come after this bundle: say ready once they have run and registered.
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => post({ type: "ready" }));
} else {
  post({ type: "ready" });
}
startMermaid();

// VS Code's webview drops Cmd+C, so copies go through the host clipboard.
document.addEventListener("keydown", (event) => {
  const field = document.activeElement?.closest("input, textarea");
  const text = window.getSelection()?.toString() ?? "";
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "c" && !field && text) {
    event.preventDefault();
    post({ type: "copy", text });
  }
});

// Right-clicking a link selects it so the menu's Copy is enabled; that Copy then copies the address.
document.addEventListener("contextmenu", (event) => {
  const link = (event.target as HTMLElement).closest("a[data-href]");
  if (link) {
    window.getSelection()?.selectAllChildren(link);
  }
});

document.addEventListener("copy", (event) => {
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  const link = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("a[data-href]");
  if (link && selection?.toString() === link.textContent) {
    event.preventDefault();
    event.clipboardData?.setData("text/plain", link.dataset.href!);
  }
});
