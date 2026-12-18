// What the host behind the chat can do. Argus turns everything on; a host without a local Claude Code process
// (a web app talking to a hosted agent) turns off what it can't back, and that UI is not drawn.
export interface ChatFeatures {
  // Rewind to here: restore files and the conversation to a message.
  rewind: boolean;
  // Fork from here: start a new chat from a message.
  fork: boolean;
  // `!` shell commands in the message box.
  shell: boolean;
  // `@` file picker and the Add file button.
  fileMentions: boolean;
  // `#` picker for other sessions.
  agentMentions: boolean;
  // `/` menu of the session's slash commands.
  slashCommands: boolean;
  // Review pane and its diff buttons.
  review: boolean;
  // Ask aside: side questions that don't join the transcript.
  aside: boolean;
  rename: boolean;
  archive: boolean;
  // Add agent: start another agent beside this one.
  addAgent: boolean;
  permissionModes: boolean;
  modelPicker: boolean;
}

export const ALL_FEATURES: ChatFeatures = {
  rewind: true,
  fork: true,
  shell: true,
  fileMentions: true,
  agentMentions: true,
  slashCommands: true,
  review: true,
  aside: true,
  rename: true,
  archive: true,
  addAgent: true,
  permissionModes: true,
  modelPicker: true
};

let current: ChatFeatures = ALL_FEATURES;

export function setFeatures(features: Partial<ChatFeatures>): void {
  current = { ...ALL_FEATURES, ...features };
}

// Fixed when the chat mounts, so components read it directly instead of subscribing.
export function features(): ChatFeatures {
  return current;
}
