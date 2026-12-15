// With a thread open beside the conversation, a shortcut goes to whichever of the two holds the focus.
export function hasKeys(root: Element | null): boolean {
  return (root?.closest(".chat-beside") ?? null) === (document.activeElement?.closest(".chat-beside") ?? null);
}
