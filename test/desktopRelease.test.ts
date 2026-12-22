// Packaging and release logic that needs no Electron: the OS-integration switch, the product name (defined only in
// desktop/electron-builder.yml), the About text and credits, what signing does with and without its secrets, the
// electron-builder arguments, and the config's fuses.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { osIntegrationAllowed } from "../desktop/main/osIntegration.ts";
import { aboutText, CREDITS } from "../desktop/shared/credits.ts";
import { configScalar } from "../desktop/shared/product.ts";
// @ts-expect-error a plain .mjs script with no types
import { builderArgs, builderEnv, signingPlan, withApiKeyFile } from "../scripts/desktop-dist.mjs";

const root = path.resolve(import.meta.dirname, "..");
const config = fs.readFileSync(path.join(root, "desktop", "electron-builder.yml"), "utf8");

describe("OS integration", () => {
  it("is for installed apps only, and ARGUS_DESKTOP_NO_OS_INTEGRATION=1 turns it off even then", () => {
    assert.equal(osIntegrationAllowed(true, {}), true);
    assert.equal(osIntegrationAllowed(false, {}), false);
    assert.equal(osIntegrationAllowed(true, { ARGUS_DESKTOP_NO_OS_INTEGRATION: "1" }), false);
    assert.equal(osIntegrationAllowed(true, { ARGUS_DESKTOP_NO_OS_INTEGRATION: "0" }), true);
  });
});

describe("builder config", () => {
  it("reads the product name and app id from the one config file", () => {
    assert.equal(configScalar(config, "productName"), "Argus Desktop");
    assert.equal(configScalar(config, "appId"), "co.importstar.argus.desktop");
    assert.equal(configScalar('productName: "Quoted Name"  # note\nx: 1', "productName"), "Quoted Name");
    assert.equal(configScalar("a: 1", "productName"), undefined);
    // Nested keys are not top-level ones.
    assert.equal(configScalar("win:\n  productName: nested", "productName"), undefined);
  });

  it("keeps RunAsNode on (the daemon fallback needs it) and unpacks what is read from disk", () => {
    assert.match(config, /^\s+runAsNode: true$/m);
    for (const entry of ["hooks/**", "skills/**", "out/chat/daemon.js", "node_modules/@lydell/node-pty*/**"]) {
      assert.ok(config.includes(`- ${entry}`), `${entry} is not unpacked`);
    }
    assert.match(config, /^\s+main: out\/desktop\/main\.js$/m);
  });
});

describe("macOS URL scheme and notarisation key", () => {
  it("declares the argus scheme so Info.plist gets CFBundleURLTypes", () => {
    assert.match(config, /^protocols:\r?\n\s+- name: Argus\r?\n\s+schemes:\r?\n\s+- argus\r?$/m);
  });

  it("turns an APPLE_API_KEY holding the key text into a file path, and leaves a path alone", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "argus-key-test-"));
    try {
      const text = "-----BEGIN PRIVATE KEY-----\nMIabc\n-----END PRIVATE KEY-----";
      const result = withApiKeyFile({ APPLE_API_KEY: text, X: "1" }, dir);
      assert.equal(result.X, "1");
      assert.ok(fs.existsSync(result.APPLE_API_KEY));
      assert.equal(fs.readFileSync(result.APPLE_API_KEY, "utf8"), `${text}\n`);
      const env = { APPLE_API_KEY: "/keys/AuthKey.p8" };
      assert.equal(withApiKeyFile(env, dir), env);
      assert.deepEqual(withApiKeyFile({}, dir), {});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("signing is off without its secrets and never fails the build", () => {
  it("Windows: unsigned, Azure Trusted Signing, or a certificate", () => {
    assert.deepEqual(signingPlan("win32", {}).overrides, []);
    assert.match(signingPlan("win32", {}).notes[0], /UNSIGNED/);
    const azure = signingPlan("win32", { AZURE_TRUSTED_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net", AZURE_TRUSTED_SIGNING_ACCOUNT: "acct", AZURE_TRUSTED_SIGNING_PROFILE: "prof", AZURE_TRUSTED_SIGNING_PUBLISHER: "CN=Import Star" });
    assert.equal(azure.overrides.length, 4);
    assert.ok(azure.overrides.includes("-c.win.azureSignOptions.publisherName=CN=Import Star"));
    // electron-builder requires the publisher name: without it the build stays unsigned instead of failing validation.
    assert.match(signingPlan("win32", { AZURE_TRUSTED_SIGNING_ENDPOINT: "e", AZURE_TRUSTED_SIGNING_ACCOUNT: "a", AZURE_TRUSTED_SIGNING_PROFILE: "p" }).notes[0], /UNSIGNED/);
    assert.match(azure.notes[0], /Azure/);
    // A partial Azure setup is not enough.
    assert.match(signingPlan("win32", { AZURE_TRUSTED_SIGNING_ENDPOINT: "x" }).notes[0], /UNSIGNED/);
    assert.match(signingPlan("win32", { WIN_CSC_LINK: "file.pfx" }).notes[0], /certificate/);
    // CSC_LINK is the Mac certificate: Windows neither reports it nor passes it on.
    assert.match(signingPlan("win32", { CSC_LINK: "mac.p12" }).notes[0], /UNSIGNED/);
    assert.deepEqual(builderEnv("win32", { CSC_LINK: "mac.p12", CSC_KEY_PASSWORD: "x", WIN_CSC_LINK: "w.pfx", PATH: "p" }), { WIN_CSC_LINK: "w.pfx", PATH: "p" });
    assert.equal(builderEnv("darwin", { CSC_LINK: "mac.p12" }).CSC_LINK, "mac.p12");
  });

  it("macOS: ignores the keychain without CSC_LINK, signs with it, notarises only with credentials", () => {
    const none = signingPlan("darwin", {});
    assert.deepEqual(none.overrides, ["-c.mac.identity=-", "-c.mac.notarize=false"]);
    assert.match(none.notes[0], /UNSIGNED/);
    assert.deepEqual(signingPlan("darwin", { CSC_LINK: "x" }).overrides, ["-c.mac.notarize=false"]);
    assert.deepEqual(signingPlan("darwin", { CSC_LINK: "x", APPLE_ID: "a", APPLE_APP_SPECIFIC_PASSWORD: "b", APPLE_TEAM_ID: "c" }).overrides, ["-c.mac.notarize=true"]);
    assert.deepEqual(signingPlan("darwin", { CSC_LINK: "x", APPLE_API_KEY: "k", APPLE_API_KEY_ID: "i", APPLE_API_ISSUER: "s" }).overrides, ["-c.mac.notarize=true"]);
  });

  it("builds this OS and CPU's targets, never publishes", () => {
    assert.deepEqual(builderArgs("win32", "x64", { dirOnly: false }).slice(0, 3), ["--win", "nsis", "--x64"]);
    assert.deepEqual(builderArgs("darwin", "arm64", { dirOnly: false }).slice(0, 4), ["--mac", "dmg", "zip", "--arm64"]);
    assert.deepEqual(builderArgs("linux", "x64", { dirOnly: false }).slice(0, 4), ["--linux", "AppImage", "deb", "--x64"]);
    assert.deepEqual(builderArgs("win32", "x64", { dirOnly: true }).slice(0, 3), ["--dir", "--win", "--x64"]);
    assert.ok(builderArgs("linux", "x64", { dirOnly: false }).join(" ").endsWith("--publish never"));
  });
});

describe("About box", () => {
  it("lists versions, links and every credited package, and the credits match each package's licence", () => {
    const { message, detail } = aboutText({ productName: "Argus Desktop", version: "1.2.3", electron: "45", chrome: "140", node: "24", homepage: "https://example.com/home", issues: "https://example.com/issues" });
    assert.equal(message, "Argus Desktop");
    assert.match(detail, /Version 1\.2\.3/);
    assert.match(detail, /https:\/\/example\.com\/issues/);
    for (const credit of CREDITS) {
      assert.ok(detail.includes(credit.name), credit.name);
      const pkg = JSON.parse(fs.readFileSync(path.join(root, "node_modules", ...credit.package.split("/"), "package.json"), "utf8"));
      assert.equal(pkg.license, credit.license, `${credit.package} is licensed ${pkg.license}, not ${credit.license}`);
    }
    // The ones the task requires by name; codicons must be credited (CC-BY-4.0).
    for (const name of ["Codicons", "CodeMirror", "xterm.js", "node-pty", "picomatch", "jsonc-parser", "vscode-uri", "Preact", "Electron"]) {
      assert.ok(CREDITS.some((credit) => credit.name === name), name);
    }
    assert.match(detail, /Codicons \(CC-BY-4\.0\)/);
  });
});

describe("the .vsix", () => {
  it("leaves out the desktop app and its build output", () => {
    const ignore = fs.readFileSync(path.join(root, ".vscodeignore"), "utf8").split(/\r?\n/);
    for (const entry of ["desktop/**", "out/desktop/**", "dist/**"]) {
      assert.ok(ignore.includes(entry), `.vscodeignore does not list ${entry}`);
    }
  });
});

describe("THIRD_PARTY_NOTICES.txt", () => {
  it("has the licence of every credited package and of bundled code with no installed package, and fails on an unresolved name", { skip: !fs.existsSync(path.join(root, "out", "desktop", "main.js.map")) }, () => {
    const result = spawnSync(process.execPath, [path.join(root, "scripts", "desktop-notices.mjs")], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const text = fs.readFileSync(path.join(root, "out", "desktop", "THIRD_PARTY_NOTICES.txt"), "utf8");
    for (const credit of CREDITS) {
      assert.match(text, new RegExp("^" + credit.package.replace(/[/@.]/g, String.raw`\$&`) + " [0-9]", "m"), `${credit.package} is not in the notices`);
    }
    // vscode-uri's webpack bundle includes path-browserify, which has no installed package: its notice comes from the source map.
    assert.match(text, /^path-browserify$/m);
    assert.match(text, /Copyright Joyent, Inc\./);
    // Mermaid copies other libraries (d3 and more) into its own files and credits them in the notices file it ships.
    assert.match(text, /^Third-party code inside mermaid:$/m);
    const shipped = fs.readFileSync(path.join(root, "node_modules", "mermaid", "THIRD_PARTY_NOTICES"), "utf8").trim();
    assert.ok(shipped.includes("d3") && text.includes(shipped), "Mermaid's own third-party notices are missing");
  });
});
