import assert from "node:assert/strict";
import { describe, it } from "node:test";
// @ts-expect-error a plain .mjs script without types
import { mergeManifests } from "../scripts/merge-update-manifests.mjs";

const manifest = (arch: string, version = "1.2.3") => `version: ${version}
files:
  - url: Argus-Desktop-${version}-mac-${arch}.zip
    sha512: aaa${arch}
    size: 100
  - url: Argus-Desktop-${version}-mac-${arch}.dmg
    sha512: bbb${arch}
    size: 200
path: Argus-Desktop-${version}-mac-${arch}.zip
sha512: aaa${arch}
releaseDate: '2026-01-01T00:00:00.000Z'
`;

describe("mergeManifests", () => {
  it("joins the files of each architecture and keeps the rest of the first manifest", () => {
    const merged = mergeManifests([manifest("arm64"), manifest("x64")]) as string;
    assert.match(merged, /mac-arm64\.zip/);
    assert.match(merged, /mac-arm64\.dmg/);
    assert.match(merged, /mac-x64\.zip/);
    assert.match(merged, /mac-x64\.dmg/);
    assert.match(merged, /^path: Argus-Desktop-1\.2\.3-mac-arm64\.zip$/m);
    assert.match(merged, /^releaseDate:/m);
    assert.equal(merged.match(/- url:/g)?.length, 4);
  });

  it("does not repeat a file and refuses mixed versions", () => {
    assert.equal((mergeManifests([manifest("x64"), manifest("x64")]) as string).match(/- url:/g)?.length, 2);
    assert.throws(() => mergeManifests([manifest("x64"), manifest("arm64", "1.2.4")]), /different versions/);
  });
});
