import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type WidgetCard, widgetCall, widgetSrcdoc } from "../chat/webview/htmlWidget.ts";

describe("widgetSrcdoc", () => {
  const doc = widgetSrcdoc('<!doctype html><SCRIPT src="https://cdn.jsdelivr.net/npm/x@1/x.js"></SCRIPT><script>go()</script>', "abc+/=", ["https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net"], "--vscode-foreground: #fff", "dark");

  it("gives every script the page nonce, so the inherited CSP lets it run", () => {
    assert.equal(doc.match(/<script\b/gi)?.length, 3);
    assert.equal(doc.match(/<script nonce="abc\+\/="/gi)?.length, 3);
  });

  it("limits scripts to the CDN hosts and images to data: before any widget script", () => {
    const policy = doc.indexOf(`content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net"`);
    assert.ok(policy > 0 && policy < doc.search(/<script/i));
  });

  it("keeps one doctype at the start", () => {
    assert.ok(doc.startsWith("<!DOCTYPE html>"));
    assert.equal(doc.match(/<!doctype/gi)?.length, 1);
  });
});

describe("widgetCall", () => {
  it("redraws a card shown again with the same id in place and drops its old updates", () => {
    const cards = new Map<string, WidgetCard>();
    const card = widgetCall(cards, "t1", false, { id: "status", title: "Status", html: "<p>1</p>" });
    assert.equal(widgetCall(cards, "t2", true, { id: "status", data: { step: 1 } }), undefined);
    assert.deepEqual(card?.updates, [{ step: 1 }]);
    assert.equal(widgetCall(cards, "t3", false, { id: "status", title: "Status", html: "<p>2</p>" }), undefined);
    assert.equal(card?.id, "t1");
    assert.equal(card?.html, "<p>2</p>");
    assert.deepEqual(card?.updates, []);
  });

  it("adds a new card each time when no id is given, and ignores updates for unknown ids", () => {
    const cards = new Map<string, WidgetCard>();
    assert.ok(widgetCall(cards, "t1", false, { title: "A", html: "a" }));
    assert.ok(widgetCall(cards, "t2", false, { title: "A", html: "a" }));
    assert.equal(widgetCall(cards, "t3", true, { id: "missing", data: 1 }), undefined);
  });
});
