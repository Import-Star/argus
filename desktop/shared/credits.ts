// Third-party code the About box credits by name. The full text of every licence of what is bundled is in
// THIRD_PARTY_NOTICES.txt, generated at build time (scripts/desktop-notices.mjs). test/desktopRelease.test.ts checks
// each `license` here against the package's own package.json.
export interface Credit {
  name: string;
  package: string;
  license: string;
  note?: string;
}

export const CREDITS: readonly Credit[] = [
  { name: "Electron", package: "electron", license: "MIT" },
  { name: "Codicons", package: "@vscode/codicons", license: "CC-BY-4.0", note: "icon font, (c) Microsoft Corporation" },
  { name: "CodeMirror", package: "@codemirror/view", license: "MIT", note: "and the other @codemirror packages" },
  { name: "xterm.js", package: "@xterm/xterm", license: "MIT" },
  { name: "node-pty", package: "@lydell/node-pty", license: "MIT" },
  { name: "picomatch", package: "picomatch", license: "MIT" },
  { name: "jsonc-parser", package: "jsonc-parser", license: "MIT" },
  { name: "vscode-uri", package: "vscode-uri", license: "MIT" },
  { name: "Preact", package: "preact", license: "MIT" },
  { name: "electron-updater", package: "electron-updater", license: "MIT" }
];

export interface AboutInput {
  productName: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  homepage?: string;
  docs?: string;
  issues?: string;
  noticesFile?: string;
}

// Message and detail text of the About dialog.
export function aboutText(input: AboutInput): { message: string; detail: string } {
  const lines = [
    `Version ${input.version}`,
    `Electron ${input.electron}, Chromium ${input.chrome}, Node.js ${input.node}`,
    "",
    "Licensed under the MIT licence.",
    ""
  ];
  if (input.homepage) lines.push(`Home: ${input.homepage}`);
  if (input.docs) lines.push(`Documentation: ${input.docs}`);
  if (input.issues) lines.push(`Report a problem: ${input.issues}`);
  lines.push("", "Includes third-party software:");
  for (const credit of CREDITS) {
    lines.push(`  ${credit.name} (${credit.license})${credit.note ? `, ${credit.note}` : ""}`);
  }
  lines.push("", 'The full licence texts are in "Third-Party Licences".');
  return { message: input.productName, detail: lines.join("\n") };
}
