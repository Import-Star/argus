import { render } from "preact";
import type { HostMessage } from "../../src/chat/protocol";
import { App } from "./App";
import "./chat.css";
import { setFeatures, type ChatFeatures } from "./features";
import { startMermaid } from "./mermaid";
import { dispatch, post, setHost, type ChatHost } from "./store";

export type { ChatFeatures, ChatHost, HostMessage };
export type { WebviewMessage } from "../../src/chat/protocol";

export interface ChatOptions {
  host: ChatHost;
  // Left out means on.
  features?: Partial<ChatFeatures>;
  // Where the page serves the package's mermaid.js, loaded the first time a reply has a diagram. Without it,
  // ```mermaid blocks stay as code.
  mermaidUrl?: string;
}

export interface MountedChat {
  // Hand the chat one message from the host, such as a reply arriving.
  receive(message: HostMessage): void;
  unmount(): void;
}

// Draws the chat into `root`. The page must set the chat's colour and font variables, as theme-vscode.css does for VS Code.
export function mountChat(root: HTMLElement, options: ChatOptions): MountedChat {
  setHost(options.host);
  setFeatures(options.features ?? {});
  render(<App />, root);
  root.addEventListener("click", onCopyClick);
  const stopMermaid = options.mermaidUrl ? startMermaid(root, options.mermaidUrl) : undefined;
  return {
    receive: dispatch,
    unmount: () => {
      stopMermaid?.();
      root.removeEventListener("click", onCopyClick);
      render(null, root);
    }
  };
}

// Copy buttons on code blocks and replies send a `copy` message: the host puts the text on the clipboard.
function onCopyClick(event: MouseEvent): void {
  const button = (event.target as HTMLElement).closest<HTMLElement>(".copy-btn");
  if (!button) {
    return;
  }
  post({ type: "copy", text: button.dataset.copy ?? button.closest(".code-block")?.querySelector("pre")?.textContent ?? "" });
  button.classList.add("copied");
  window.setTimeout(() => button.classList.remove("copied"), 1200);
}
