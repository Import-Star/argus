import tls from "node:tls";

// Node trusts only its own certificate list, so fetch fails behind a proxy that inspects TLS, though browsers on the
// same machine work. An app opened from the dock or Start menu can't be told with NODE_EXTRA_CA_CERTS either.
export function trustSystemCertificates(log: (message: string) => void = console.warn): void {
  const api = tls as unknown as {
    getCACertificates?: (type: "default" | "system") => string[];
    setDefaultCACertificates?: (certificates: string[]) => void;
  };
  try {
    api.setDefaultCACertificates?.([...new Set([...(api.getCACertificates?.("default") ?? []), ...(api.getCACertificates?.("system") ?? [])])]);
  } catch (error) {
    log(`Argus: the system's certificates could not be loaded: ${(error as Error).message}`);
  }
}
