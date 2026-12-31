// Loaded into Electron before the app (harness.mjs, ARGUS_TEST_BACKGROUND=1, macOS only): windows are transparent, let
// clicks through and never take the keyboard, there is no Dock icon, and the clipboard is a stand-in.
const { app, BrowserWindow, clipboard } = require("electron");

app.setActivationPolicy("accessory");

let focused = null;
const setFocused = (next) => {
  if (focused === next) return;
  const before = focused;
  focused = next;
  if (before && !before.isDestroyed()) before.emit("blur", {});
  next?.emit("focus", {});
};
BrowserWindow.getFocusedWindow = () => focused;

app.on("browser-window-created", (_event, win) => {
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  // A window macOS counts as covered would stop drawing and slow its timers.
  win.webContents.setBackgroundThrottling(false);
  win.show = () => {
    win.showInactive();
    setFocused(win);
  };
  win.focus = () => {
    if (win.isVisible()) setFocused(win);
  };
  win.isFocused = () => focused === win;
  const release = () => focused === win && setFocused(BrowserWindow.getAllWindows().find((other) => other !== win && !other.isDestroyed() && other.isVisible()) ?? null);
  win.on("hide", release);
  win.on("closed", release);
});

let text = "";
clipboard.readText = () => text;
clipboard.writeText = (value) => {
  text = String(value);
};
