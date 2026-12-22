import * as os from "os";
import * as path from "path";

// ARGUS_CHAT_SOCKET replaces the socket or pipe path, for tests and isolated runs; pair it with a temporary home
// (USERPROFILE on Windows, HOME elsewhere) so the info and log files are isolated too.
export function daemonPaths(): { socket: string; info: string; log: string; newest: string; prActivity: string } {
  const dir = path.join(os.homedir(), ".claude", "argus");
  return {
    socket: process.env.ARGUS_CHAT_SOCKET || (process.platform === "win32" ? `\\\\.\\pipe\\argus-chat-${os.userInfo().username}` : path.join(dir, "chat.sock")),
    info: path.join(dir, "chat-daemon.json"),
    log: path.join(dir, "chat-daemon.log"),
    newest: path.join(dir, "chat-daemon-newest.json"),
    prActivity: path.join(dir, "pr-activity.json")
  };
}
