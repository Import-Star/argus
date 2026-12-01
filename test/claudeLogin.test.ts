import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSignInError, parseSignInCode, signedOut } from "../src/chat/claudeLogin.ts";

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

describe("signedOut", () => {
  it("is true only with no sign-in and no API key on Anthropic's API", () => {
    assert.equal(signedOut({ tokenSource: "none", apiProvider: "firstParty" }), true);
    assert.equal(signedOut({ tokenSource: "none" }), true);
    assert.equal(signedOut({ email: "a@b.c", subscriptionType: "Claude Team", apiProvider: "firstParty" } as never), false);
    assert.equal(signedOut({ tokenSource: "none", apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" }), false);
    assert.equal(signedOut({ tokenSource: "none", apiProvider: "bedrock" }), false);
    assert.equal(signedOut(undefined), false);
  });
});

describe("isSignInError", () => {
  it("spots Claude Code's sign-in errors and nothing else", () => {
    assert.equal(isSignInError("Unable to validate model: OAuth refresh token is no longer valid; run /login to re-authenticate"), true);
    assert.equal(isSignInError("Failed to authenticate: OAuth session expired and could not be refreshed"), true);
    assert.equal(isSignInError("Not logged in. Run claude auth login to authenticate."), true);
    assert.equal(isSignInError("Claude Opus is not available with the Claude Pro plan. run /logout and /login for the plan to take effect"), false);
    assert.equal(isSignInError("Request timed out"), false);
    assert.equal(isSignInError("API Error: 529 overloaded"), false);
  });
});
