// Secrets (the vscode SecretStorage), encrypted with the operating system's keychain through Electron's
// safeStorage in the real app. The encryptor is passed in so this can be tested without Electron.
import { readJson, writeJsonAtomic } from "./jsonFile.ts";

export interface Encryptor {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(encrypted: Buffer): string;
}

export class SecretStore {
  private readonly file: string;
  private readonly encryptor: Encryptor;

  constructor(file: string, encryptor: Encryptor) {
    this.file = file;
    this.encryptor = encryptor;
  }

  get(key: string): string | undefined {
    const stored = readJson<Record<string, string>>(this.file, {})[key];
    if (stored === undefined || !this.encryptor.isAvailable()) {
      return undefined;
    }
    try {
      return this.encryptor.decrypt(Buffer.from(stored, "base64"));
    } catch {
      return undefined;
    }
  }

  store(key: string, value: string): void {
    if (!this.encryptor.isAvailable()) {
      throw new Error("This computer has no keychain Argus Desktop can use, so it will not store secrets.");
    }
    const all = readJson<Record<string, string>>(this.file, {});
    all[key] = this.encryptor.encrypt(value).toString("base64");
    writeJsonAtomic(this.file, all);
  }

  delete(key: string): void {
    const all = readJson<Record<string, string>>(this.file, {});
    if (key in all) {
      delete all[key];
      writeJsonAtomic(this.file, all);
    }
  }
}
