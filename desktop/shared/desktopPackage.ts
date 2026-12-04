// The desktop-only part of package.json (desktop/package.desktop.json): extra settings merged into the extension's
// contributes.configuration, only in the desktop app.

interface Property {
  default?: unknown;
  defaultByPlatform?: Record<string, unknown>;
  [key: string]: unknown;
}
interface Section {
  title?: string;
  properties?: Record<string, Property>;
}
export interface DesktopPackage {
  contributes?: { configuration?: Section | Section[] };
}

const sectionsOf = (value: Section | Section[] | undefined): Section[] => (Array.isArray(value) ? value : value ? [value] : []);

function resolved(property: Property, platform: string): Property {
  const { defaultByPlatform, ...rest } = property;
  return defaultByPlatform && platform in defaultByPlatform ? { ...rest, default: defaultByPlatform[platform] } : rest;
}

// Flat key to default for this platform.
export function desktopDefaults(desktop: DesktopPackage | undefined, platform: string): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const section of sectionsOf(desktop?.contributes?.configuration)) {
    for (const [key, property] of Object.entries(section.properties ?? {})) {
      defaults[key] = resolved(property, platform).default;
    }
  }
  return defaults;
}

// A copy of packageJSON whose configuration also has the desktop sections (as an array).
export function mergeDesktopPackage<T extends { contributes?: { configuration?: unknown } }>(packageJSON: T, desktop: DesktopPackage | undefined, platform: string): T {
  const extra = sectionsOf(desktop?.contributes?.configuration).map((section) => ({
    ...section,
    properties: Object.fromEntries(Object.entries(section.properties ?? {}).map(([key, property]) => [key, resolved(property, platform)]))
  }));
  if (extra.length === 0) {
    return packageJSON;
  }
  const existing = sectionsOf(packageJSON.contributes?.configuration as Section | Section[] | undefined);
  return { ...packageJSON, contributes: { ...packageJSON.contributes, configuration: [...existing, ...extra] } };
}
