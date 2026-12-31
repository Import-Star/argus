// Entry point of the Electron utilityProcess that hosts the extension (bundled to out/desktop/exthost.js).
import { startExtensionHost } from "./host.ts";
import { trustSystemCertificates } from "./systemCertificates.ts";

trustSystemCertificates();

const port = (process as unknown as { parentPort?: { postMessage(message: unknown): void; on(event: "message", listener: (event: { data: unknown }) => void): void; off?(event: "message", listener: (event: { data: unknown }) => void): void } }).parentPort;
if (!port) {
  throw new Error("The Argus extension host must run in an Electron utility process.");
}

// A promise nobody awaits (a call still pending when the window closes) must not print Node's warning.
process.on("unhandledRejection", (reason) => {
  process.stderr.write(`unhandled rejection: ${(reason as Error)?.message ?? reason}
`);
});

const host = startExtensionHost({
  transport: {
    post: (message) => port.postMessage(message),
    listen(listener) {
      const wrapped = (event: { data: unknown }) => listener(event.data);
      port.on("message", wrapped);
      return () => port.off?.("message", wrapped);
    }
  }
});

host.activated.catch((error) => {
  process.stderr.write(`Argus extension failed to activate: ${error?.stack ?? error}\n`);
});
