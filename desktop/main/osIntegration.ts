// Whether the app may change OS-wide state (the argus:// protocol handler, login items) or update itself.
// Only an installed (packaged) app does, and ARGUS_DESKTOP_NO_OS_INTEGRATION=1 turns it off even then: tests and the
// packaged smoke run use it so they never register anything or look for or download an update.
export function osIntegrationAllowed(isPackaged: boolean, env: Record<string, string | undefined> = process.env): boolean {
  return isPackaged && env.ARGUS_DESKTOP_NO_OS_INTEGRATION !== "1";
}
