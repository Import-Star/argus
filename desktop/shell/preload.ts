// Preload of the window page: the only way it talks to the main process.
import { contextBridge, ipcRenderer } from "electron";

const CHANNEL = "argus:shell";

contextBridge.exposeInMainWorld("argusShell", {
  send: (message: unknown) => ipcRenderer.send(CHANNEL, message),
  onMessage: (listener: (message: unknown) => void) => {
    ipcRenderer.on(CHANNEL, (_event, message) => listener(message));
  }
});
