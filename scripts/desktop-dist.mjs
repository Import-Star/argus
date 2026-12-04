// `npm run desktop:dist` (installers for this OS) and `npm run desktop:dist:dir` (the unpacked app only, dist/win-unpacked
// etc.): builds the desktop bundles, writes THIRD_PARTY_NOTICES, checks node-pty's prebuilt files, and runs
// electron-builder with desktop/electron-builder.yml. `--publish never` always: publishing is the release workflow's job.
//
// Signing is off unless its secrets exist, and a missing secret never fails the build. It is read from the environment:
//   Windows  AZURE_TRUSTED_SIGNING_ENDPOINT, AZURE_TRUSTED_SIGNING_ACCOUNT, AZURE_TRUSTED_SIGNING_PROFILE and
//            AZURE_TRUSTED_SIGNING_PUBLISHER (the certificate subject), all four required
//            (plus AZURE_TENANT_ID / AZURE_CLIENT_ID / AZURE_CLIENT_SECRET, which Azure's SDK reads), or WIN_CSC_LINK (+ WIN_CSC_KEY_PASSWORD) for a certificate.
//            CSC_LINK is the macOS certificate and is never used for Windows.
//   macOS    CSC_LINK (+ CSC_KEY_PASSWORD) or CSC_NAME for the Developer ID Application certificate; notarisation with
//            APPLE_API_KEY (a .p8 file path, or the key's text, which is written to a temp file), APPLE_API_KEY_ID, APPLE_API_ISSUER, or APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { configScalar } from "../desktop/shared/product.ts";

const args = process.argv.slice(2);
const dirOnly = args.includes("--dir");
const noCompile = args.includes("--no-compile");
// A secret that does not exist reaches a workflow step as an empty string. Drop those so electron-builder never sees an
// empty CSC_LINK or APPLE_ID and takes the build for a signed one.
const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ""));
const has = (...names) => names.every((name) => Boolean(env[name]));

// What the platform's signing needs, as electron-builder CLI overrides plus a line for the log.
export function signingPlan(platform, environment) {
  const present = (...names) => names.every((name) => Boolean(environment[name]));
  const overrides = [];
  const notes = [];
  if (platform === "win32") {
    if (present("AZURE_TRUSTED_SIGNING_ENDPOINT", "AZURE_TRUSTED_SIGNING_ACCOUNT", "AZURE_TRUSTED_SIGNING_PROFILE", "AZURE_TRUSTED_SIGNING_PUBLISHER")) {
      overrides.push(
        `-c.win.azureSignOptions.endpoint=${environment.AZURE_TRUSTED_SIGNING_ENDPOINT}`,
        `-c.win.azureSignOptions.codeSigningAccountName=${environment.AZURE_TRUSTED_SIGNING_ACCOUNT}`,
        `-c.win.azureSignOptions.certificateProfileName=${environment.AZURE_TRUSTED_SIGNING_PROFILE}`,
        // electron-builder's schema requires it: the subject (CN) of the signing certificate.
        `-c.win.azureSignOptions.publisherName=${environment.AZURE_TRUSTED_SIGNING_PUBLISHER}`
      );
      notes.push("Windows: signing with Azure Trusted Signing");
    } else if (present("WIN_CSC_LINK")) {
      notes.push("Windows: signing with the certificate in WIN_CSC_LINK");
    } else {
      notes.push("Windows: UNSIGNED (no complete AZURE_TRUSTED_SIGNING_* set or WIN_CSC_LINK); SmartScreen will warn on install");
    }
  } else if (platform === "darwin") {
    if (present("CSC_LINK") || present("CSC_NAME")) {
      const notarise = present("APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER") || present("APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID");
      overrides.push(`-c.mac.notarize=${notarise}`);
      notes.push(notarise ? "macOS: signing and notarising" : "macOS: signed but NOT notarised (no APPLE_API_* or APPLE_ID credentials)");
    } else {
      // Never pick up whatever identity the build machine's keychain happens to have. "-" signs ad hoc: the fuses are
      // flipped in the Electron binary, and an arm64 app with a broken (or no) signature does not launch at all.
      overrides.push("-c.mac.identity=-", "-c.mac.notarize=false");
      notes.push("macOS: UNSIGNED and not notarised (no CSC_LINK / CSC_NAME); Gatekeeper blocks it until the user opens it once and allows it in System Settings > Privacy & Security > Open Anyway (macOS 14 and earlier: right-click > Open), and auto-update will not install");
    }
  } else {
    notes.push("Linux: packages are not signed");
  }
  return { overrides, notes };
}

// The environment electron-builder gets. On Windows it would fall back to CSC_LINK (the macOS certificate) when
// WIN_CSC_LINK is missing, so it is dropped there.
export function builderEnv(platform, environment) {
  const copy = { ...environment };
  if (platform === "win32") {
    delete copy.CSC_LINK;
    delete copy.CSC_KEY_PASSWORD;
    delete copy.CSC_NAME;
  }
  return copy;
}

// APPLE_API_KEY must be the PATH of the App Store Connect .p8 key. A CI secret holds the key's text, so when the value is the
// text, write it to a file under `dir` and point APPLE_API_KEY at that.
export function withApiKeyFile(environment, dir) {
  const key = environment.APPLE_API_KEY;
  if (!key || !key.includes("-----BEGIN")) {
    return environment;
  }
  const file = path.join(dir, "AuthKey.p8");
  writeFileSync(file, key.endsWith("\n") ? key : `${key}\n`, { mode: 0o600 });
  return { ...environment, APPLE_API_KEY: file };
}

export function builderArgs(platform, arch, options) {
  const targets =
    platform === "win32" ? ["--win", "nsis", "--x64"] : platform === "darwin" ? ["--mac", "dmg", "zip", arch === "arm64" ? "--arm64" : "--x64"] : ["--linux", "AppImage", "deb", "--x64"];
  return [...(options.dirOnly ? ["--dir", ...targets.filter((arg) => arg.startsWith("--"))] : targets), "--config", "desktop/electron-builder.yml", "--publish", "never"];
}

if (import.meta.main) {
  const keyDir = mkdtempSync(path.join(tmpdir(), "argus-dist-"));
  const buildEnvironment = withApiKeyFile(env, keyDir);
  process.on("exit", () => rmSync(keyDir, { recursive: true, force: true }));
  const run = (command, commandArgs) => {
    const result = spawnSync(command, commandArgs, { stdio: "inherit", env: builderEnv(process.platform, buildEnvironment), shell: false });
    if (result.status !== 0) {
      console.error(`${command} ${commandArgs.join(" ")} failed (${result.status ?? result.error?.message})`);
      process.exit(result.status ?? 1);
    }
  };
  if (!noCompile) {
    run(process.execPath, ["scripts/build-desktop.mjs"]);
  }
  for (const required of ["out/extension.js", "out/chat/daemon.js", "out/desktop/main.js"]) {
    if (!existsSync(required)) {
      console.error(`${required} is missing: run npm run compile first.`);
      process.exit(1);
    }
  }
  run(process.execPath, ["scripts/desktop-notices.mjs"]);

  // node-pty's native files come from the platform package of this machine: without it the app has no terminal.
  const pty = `@lydell/node-pty-${process.platform}-${process.arch}`;
  if (!existsSync(path.join("node_modules", pty, "prebuilds"))) {
    console.error(`${pty} is not installed (npm ci --omit=optional skips it). Argus Desktop can only be built for the OS and CPU of this machine.`);
    process.exit(1);
  }

  // The packaged package.json needs the product name for app.name (the data folder); it is defined only in the config.
  const productName = configScalar(readFileSync("desktop/electron-builder.yml", "utf8"), "productName");
  if (!productName) {
    console.error("desktop/electron-builder.yml has no productName.");
    process.exit(1);
  }

  const plan = signingPlan(process.platform, env);
  plan.notes.forEach((note) => console.log(`[signing] ${note}`));
  // electron-builder reads these to find its own bin; use the installed one rather than a global.
  const builder = createRequire(import.meta.url).resolve("electron-builder/cli.js");
  run(process.execPath, [builder, ...builderArgs(process.platform, process.arch, { dirOnly }), ...plan.overrides, `-c.extraMetadata.productName=${productName}`]);
  console.log(dirOnly ? "Unpacked app is in dist/*-unpacked." : "Installers are in dist/.");
}
