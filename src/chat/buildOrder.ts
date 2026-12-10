// Which of two chat daemon builds is newer. vscode-free so the daemon, the host and the tests share it.
export interface BuildStamp {
  // package.json version injected at build time; missing in older builds.
  version?: string;
  // The bundle's file mtime in ms.
  builtAt: number;
}

interface Semver {
  core: [number, number, number];
  pre: string[];
}

function parseSemver(version: string | undefined): Semver | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec((version ?? "").trim());
  if (!match) {
    return undefined;
  }
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split(".") : [] };
}

// Negative when a < b, positive when a > b, 0 when equal. Undefined when either side isn't a semver.
export function compareVersions(a: string | undefined, b: string | undefined): number | undefined {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) {
    return undefined;
  }
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) {
      return left.core[i] - right.core[i];
    }
  }
  // A release is newer than its prereleases.
  if (left.pre.length === 0 || right.pre.length === 0) {
    return right.pre.length - left.pre.length;
  }
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i];
    const y = right.pre[i];
    if (x === undefined) {
      return -1;
    }
    if (y === undefined) {
      return 1;
    }
    if (x === y) {
      continue;
    }
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      return Number(x) - Number(y);
    }
    if (xNum !== yNum) {
      return xNum ? -1 : 1;
    }
    return x < y ? -1 : 1;
  }
  return 0;
}

// True when candidate is a newer build than current: by version when both have one, then by time. An older
// version installed later (newer mtime) is not newer. A build with a version is newer than one without: every
// Argus released before versions were stamped lacks one, and every bundle built since carries one.
export function isNewerBuild(candidate: BuildStamp, current: BuildStamp): boolean {
  const candidateHas = parseSemver(candidate.version) !== undefined;
  const currentHas = parseSemver(current.version) !== undefined;
  if (candidateHas !== currentHas) {
    return candidateHas;
  }
  const byVersion = compareVersions(candidate.version, current.version);
  if (byVersion !== undefined && byVersion !== 0) {
    return byVersion > 0;
  }
  return candidate.builtAt > current.builtAt;
}
