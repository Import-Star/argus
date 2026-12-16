// The product name and app id live only in desktop/electron-builder.yml (top-level `productName` and `appId`). The
// packaging script passes the name on to the packaged package.json, and a development run reads the same file.

// The value of a top-level scalar key in the builder config, e.g. productName.
export function configScalar(yaml: string, key: string): string | undefined {
  const match = new RegExp(`^${key}:[ \t]*(.+?)[ \t]*$`, "m").exec(yaml);
  const raw = match?.[1];
  if (raw === undefined || raw.startsWith("#")) {
    return undefined;
  }
  return raw.replace(/[ \t]+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2");
}
