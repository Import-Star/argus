// Things the window page does itself (not the extension): shortcuts and the palette run these by name.
export const shellActions = new Map<string, () => void>();

// Their entries in the command palette.
export const SHELL_ACTION_TITLES: Record<string, string> = {
  "argus.shell.toggleSidebar": "View: Toggle Sidebar",
  "argus.shell.closeTab": "View: Close Active Tab",
  "argus.shell.save": "File: Save"
};
