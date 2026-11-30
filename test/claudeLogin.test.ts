import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSignInCode } from "../src/chat/claudeLogin.ts";

describe("parseSignInCode", () => {
  it("splits the code#state the manual sign-in page shows", () => {
    assert.deepEqual(parseSignInCode("  abc123#st4te\n"), { code: "abc123", state: "st4te" });
  });

  it("reads code and state from a pasted callback address", () => {
    assert.deepEqual(parseSignInCode("https://platform.claude.com/oauth/code/callback?code=abc&state=xyz"), { code: "abc", state: "xyz" });
  });

  it("refuses text that isn't one code#state", () => {
    for (const text of ["", "abc123", "abc#", "#xyz", "a#b#c", "abc #xyz", "https://claude.ai/?code=abc"]) {
      assert.equal(parseSignInCode(text), undefined, text);
    }
  });
});
