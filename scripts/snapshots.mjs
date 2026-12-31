import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { buildSettingGroups } from "../src/services/settingsSchema.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "out", "snapshots");
// --whats-new runs only the screens with a whatsNew crop and saves it to media/whats-new for the release notes.
const WHATS_NEW = process.argv.includes("--whats-new");
const whatsNewDir = path.join(root, "media", "whats-new");
const NOW = Date.UTC(2026, 9, 21, 10, 0, 0);
const TABS = [
  { id: "sessions", title: "Sessions" },
  { id: "projects", title: "Projects" },
  { id: "memory", title: "Memory" },
  { id: "plugins", title: "Plugins" },
  { id: "settings", title: "Settings" }
];

const LIGHT_THEME = `:root { color-scheme: light; --vscode-button-background: #005fb8; --vscode-button-foreground: #ffffff; --vscode-button-hoverBackground: #0258a8; --vscode-focusBorder: #005fb8; --vscode-textLink-foreground: #005fb8; --vscode-badge-background: #cccccc; --vscode-badge-foreground: #3b3b3b; --vscode-editor-background: #ffffff; --vscode-editor-foreground: #3b3b3b; --vscode-foreground: #3b3b3b; --vscode-descriptionForeground: #717171; --vscode-disabledForeground: #a0a0a0; --vscode-errorForeground: #cd3131; --vscode-sideBar-background: #f8f8f8; --vscode-editorWidget-background: #f3f3f3; --vscode-widget-border: #c8c8c8; --vscode-panel-border: #e5e5e5; --vscode-input-background: #ffffff; --vscode-dropdown-background: #ffffff; --vscode-dropdown-foreground: #3b3b3b; --vscode-list-hoverBackground: #e8e8e8; --vscode-quickInput-background: #f8f8f8; --vscode-quickInput-foreground: #3b3b3b; --vscode-quickInputList-focusBackground: #0060c0; --vscode-quickInputList-focusForeground: #ffffff; --vscode-charts-green: #388a34; --vscode-charts-blue: #1a85ff; --vscode-charts-yellow: #bf8803; }`;
const HC_THEME = `:root { --vscode-editor-background: #000000; --vscode-editor-foreground: #ffffff; --vscode-foreground: #ffffff; --vscode-sideBar-background: #000000; --vscode-editorWidget-background: #0c141f; --vscode-widget-border: #6fc3df; --vscode-input-background: #000000; --vscode-list-hoverBackground: transparent; --vscode-button-background: #000000; --vscode-focusBorder: #f38518; --vscode-contrastBorder: #6fc3df; --vscode-contrastActiveBorder: #f38518; --vscode-textLink-foreground: #21a6ff; --vscode-badge-background: #000000; --vscode-badge-foreground: #ffffff; }`;

const fixture = (name) => resolveTimes(JSON.parse(readFileSync(path.join(root, "test", "fixtures", "snapshots", `${name}.json`), "utf8")));

function resolveTimes(value) {
  if (typeof value === "string") {
    const match = /^@now([+-]\d+)?$/.exec(value);
    return match ? NOW + Number(match[1] ?? 0) : value;
  }
  if (Array.isArray(value)) return value.map(resolveTimes);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveTimes(item)]));
  return value;
}

function settingsMessage() {
  const configuration = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).contributes.configuration;
  const { values } = fixture("settings");
  return { type: "tab", tab: "settings", message: { type: "settings", groups: buildSettingGroups(configuration, (id) => values[id] ?? {}) } };
}

async function openIn(page, label) {
  await page.getByRole("button", { name: label }).first().click();
}

async function reviewSteps(page, { then }) {
  // Changed files start folded.
  await page.locator(".det-fold > summary").first().click();
  await page.locator(".det-file").first().click();
  for (const [line, text] of [[5, "Should subtract reject NaN inputs like add does in the validator?"], [6, "Why not reuse add(a, -b) here?"]]) {
    const row = page.locator(`[data-line="src/math.ts:new:${line}"]`);
    await row.locator(".review-line").click();
    await row.locator("textarea").fill(text);
  }
  await page.keyboard.press("Meta+Enter");
  await page.evaluate((messages) => window.__harness.play(messages), then);
}

async function reviewMarkdownSteps(page) {
  await page.locator(".det-fold > summary").first().click();
  await page.locator(".det-file").first().click();
  await page.locator(".review-file", { hasText: "README.md" }).click();
  await page.getByRole("button", { name: "Show rendered" }).click();
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".review-rendered tr")].find((el) => el.textContent.includes("subtract"));
    const range = document.createRange();
    range.selectNodeContents(row.cells[0]);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    document.querySelector(".review-rendered").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.locator(".comment-add").click();
  await page.locator(".review-rendered textarea").fill("Add a row for multiply once it lands?");
}

// Diagrams draw after Mermaid's bundle loads, so wait for both, and for the broken one to fall back to code.
async function mermaidSteps(page) {
  await page.locator(".mermaid-diagram:not([hidden]) svg").nth(1).waitFor();
  await page.locator(".mermaid-error:not([hidden])").waitFor();
}

// The widget's script only runs if the frame's CSP lets it, so wait for its output, then send a value to the composer.
async function widgetSteps(page) {
  const frame = page.frameLocator(".html-widget iframe");
  await frame.locator("#out", { hasText: "°F" }).waitFor();
  await frame.locator("#pick").click();
  await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some((box) => box.value.startsWith("Use 21 °C")));
  const widget = page.frames().find((frame) => frame !== page.mainFrame());
  await widget.evaluate(() => argus.send("and 30 °C", { append: true }));
  await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some((box) => box.value.endsWith("°F\nand 30 °C")), null, { timeout: 2000 });
  await widget.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<a href="https://example.com/docs">docs</a>'));
  await frame.locator("a").click();
  await page.waitForFunction(() => window.__posted.some((message) => message.type === "openUrl" && message.url === "https://example.com/docs"), null, { timeout: 2000 });
  // maxHeight lets this widget grow past 600px, so a #link inside it has to scroll the transcript.
  await widget.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div id="tall"><a href="#end">jump</a><div style="height:1500px"></div><p id="end">end</p></div>'));
  await page.waitForFunction(() => document.querySelector(".html-widget iframe").getBoundingClientRect().height > 1500, null, { timeout: 2000 });
  await frame.locator('a[href="#end"]').click();
  await page.waitForFunction(() => {
    const frame = document.querySelector(".html-widget iframe");
    const end = frame.getBoundingClientRect().top + 1500;
    return end > 0 && end < window.innerHeight;
  }, null, { timeout: 2000 });
  await widget.evaluate(() => document.getElementById("tall").remove());
  // update_html calls in the fixture reach the widget in order, after its script has registered.
  await frame.locator("#upd", { hasText: "Update: 2" }).waitFor({ timeout: 2000 });
  await page.locator(".html-widget button", { hasText: "Full screen" }).click();
  await page.waitForFunction(() => document.querySelector(".html-widget iframe").getBoundingClientRect().height > window.innerHeight - 80, null, { timeout: 2000 });
  await frame.locator("#c").press("Escape");
  await page.waitForFunction(() => !document.querySelector(".html-widget.full"), null, { timeout: 2000 });
  // Remote images would let a widget send data out, so none of these may leave the frame.
  const leaks = [];
  page.on("requestfinished", (request) => request.url().startsWith("https://example.com/") && leaks.push(request.url()));
  await page.frames().find((frame) => frame !== page.mainFrame()).evaluate(() => {
    document.body.insertAdjacentHTML("beforeend", '<img src="https://example.com/img"><div style="background:url(https://example.com/css-bg)">x</div>');
    new Image().src = "https://example.com/script-img";
  });
  await page.waitForTimeout(500);
  if (leaks.length) throw new Error(`widget images left the frame: ${leaks.join(", ")}`);
}

async function planSteps(page) {
  await openIn(page, "Open plan");
  await page.locator(".plan-pane").waitFor();
  await page.evaluate(() => {
    const target = [...document.querySelectorAll(".plan-block li")].find((el) => el.textContent.includes("Totals can shift"));
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.querySelector(".plan-body").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.locator(".comment-add").click();
  await page.getByLabel("Comment", { exact: true }).fill("Is a one-cent shift acceptable for refunds too?");
  await page.getByRole("button", { name: "Save" }).click();
}

async function workflowSteps(page) {
  await openIn(page, "View workflow");
  await page.locator(".wf-agent-failed").click();
  await page.locator(".wf-output").filter({ hasText: "timed out" }).waitFor();
}

async function workflowConversationSteps(page) {
  await workflowSteps(page);
  await page.getByRole("button", { name: "Open conversation" }).click();
  await page.locator(".wf-conversation .tr-bash-cmd").waitFor();
}

async function boardSteps(page) {
  await page.getByLabel("Expand then contract").check();
  await page.locator(".pending-opt.on").waitFor();
  await page.getByRole("button", { name: "by project" }).click();
  await page.locator(".lane-label").first().waitFor();
}

async function bulkMoveSteps(page) {
  for (const title of ["Add dark mode toggle", "Add subtract to math.ts"]) await page.locator(".row", { hasText: title }).first().click({ modifiers: ["ControlOrMeta"] });
  await page.locator("#bulk-project").waitFor();
}

async function findingsSteps(page) {
  await page.locator(".tr-finding .tr-fold").first().click();
  await page.locator(".tr-finding-rows dt").first().waitFor();
}

async function textOnlySteps(page) {
  await page.keyboard.press("Meta+Shift+T");
  await page.locator('.tr-pill[aria-pressed="true"]').waitFor();
}

async function reviewPrSteps(page) {
  await page.getByRole("button", { name: "Diff of #412" }).click();
  await page.locator(".review-diff .review-line").first().waitFor();
  await page.locator(".review-gap").nth(1).getByRole("button").click();
}

async function detailsSteps(page) {
  await page.getByRole("button", { name: "Show output of yarn workspace api dev" }).click();
  await page.locator(".det-bg-output").filter({ hasText: "listening" }).waitFor();
  await page.getByRole("button", { name: /Show 2 finished/ }).click();
}

async function projectsSteps(page) {
  await page.locator(".pj-row", { hasText: "Acme Docs" }).click();
  const posted = await page.evaluate(() => window.__posted.filter((message) => message.type === "tab").map((message) => message.message));
  if (JSON.stringify(posted) !== JSON.stringify([{ type: "ready" }, { type: "openConversation", id: "acme-docs" }])) throw new Error(`unexpected open: ${JSON.stringify(posted)}`);
}

async function overviewSteps(page) {
  await page.getByRole("tab", { name: "Context" }).click();
  await page.locator(".det-section", { hasText: "Instructions" }).waitFor();
  await page.screenshot({ path: path.join(outDir, "overview-context.png"), animations: "disabled", caret: "hide" });
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByLabel("Goal").fill("Ship the checkout flow");
  await page.screenshot({ path: path.join(outDir, "overview-settings.png"), animations: "disabled", caret: "hide" });
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("tab", { name: "Threads" }).click();
  await page.getByRole("button", { name: "Resolve Fix rounding in order totals" }).click();
  await page.locator(".ov-row", { hasText: "Audit unused feature flags" }).click();
  const posted = await page.evaluate(() => window.__posted.filter((message) => ["threadArchived", "showBeside", "projectAction"].includes(message.type)));
  const wanted = [
    { type: "projectAction", action: { type: "saveProject", id: "acme-web", fields: { name: "Acme Web", goal: "Ship the checkout flow", conversationModel: "", threadModel: "sonnet", threadEffort: "high", threadPermissionMode: "acceptEdits" } } },
    { type: "threadArchived", threadId: "t3", archived: true },
    { type: "showBeside", sessionId: SESSION_ID, threadId: "t4" }
  ];
  if (JSON.stringify(posted) !== JSON.stringify(wanted)) throw new Error(`unexpected messages: ${JSON.stringify(posted)}`);
}

async function slashSteps(page) {
  await page.getByLabel("Message Claude").first().pressSequentially("/re");
  await page.locator(".cmp-command").first().waitFor();
}

async function shellSteps(page, data) {
  await page.getByLabel("Message Claude").first().pressSequentially("!ls ./sr");
  await page.evaluate((message) => window.__harness.play([message]), data.paths);
  await page.locator('.cmp-suggest[aria-label="Files"]').waitFor();
}

async function agentSteps(page) {
  await page.getByLabel("Message Claude").first().pressSequentially("ask #");
  await page.locator('.cmp-suggest[aria-label="Agents"]').waitFor();
}

async function pasteSteps(page) {
  await page.evaluate(() => {
    const box = document.querySelector(".cmp-input");
    const paste = (fill) => {
      const data = new DataTransfer();
      fill(data);
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    };
    paste((data) => data.setData("text/uri-list", "file:///work/orders/src/math.ts"));
    paste((data) => data.items.add(new File(["# Notes\nsubtract must reject NaN\n"], "notes.md", { type: "text/markdown" })));
    paste((data) => data.items.add(new File(["x"], "archive.zip", { type: "application/zip" })));
  });
  await page.locator(".cmp-note").waitFor();
}

async function asideSteps(page, data) {
  const sessionId = fixture("chat").messages.find((message) => message.type === "layout").sessionIds[0];
  await page.getByRole("button", { name: "Ask aside" }).click();
  for (const ask of data.asks) {
    await page.getByLabel("Side question", { exact: true }).last().fill(ask.question);
    await page.keyboard.press("Enter");
    const posted = await page.evaluate(() => window.__posted.filter((message) => message.type === "aside").at(-1));
    await page.evaluate((messages) => window.__harness.play(messages), [{ type: "aside", sessionId, askId: posted.askId, text: ask.text, status: ask.status }]);
  }
}

async function queueSteps(page) {
  await page.getByRole("button", { name: "Edit queued message 3" }).click();
  await page.locator(".queue-edit").waitFor();
}

async function historySteps(page) {
  const second = page.locator(".tr-item", { has: page.locator(".tr-user", { hasText: "multiply" }) });
  await second.hover();
  await second.getByRole("button", { name: "Rewind to here" }).click();
  await second.getByRole("button", { name: "Fork from here" }).click();
  const sent = await page.evaluate(() => window.__posted.filter((message) => message.type === "rewind" || message.type === "fork"));
  const [rewind, fork] = sent;
  if (rewind?.type !== "rewind" || rewind.text !== "Now add a multiply helper the same way." || fork?.type !== "fork" || fork.before !== true || fork.messageId !== rewind.userMessageId) {
    throw new Error(`unexpected rewind/fork messages: ${JSON.stringify(sent)}`);
  }
  await page.locator(".tr-item", { has: page.locator(".tr-user", { hasText: "subtract helper" }) }).locator(".tr-actions").waitFor({ state: "detached" });
  await page.locator(".tr-item", { has: page.locator(".tr-text", { hasText: "multiply" }) }).hover();
}

async function compactedSteps(page, { older }) {
  const divider = page.locator(".tr-compaction").last();
  const actions = (text) => page.locator(".tr-item", { hasText: text }).locator(".tr-actions").count();
  await page.getByRole("button", { name: "Show earlier messages" }).click();
  const asked = await page.evaluate(() => window.__posted.filter((message) => message.type === "earlier"));
  const top = (await divider.boundingBox()).y;
  await page.evaluate((message) => window.__harness.play([message]), { type: "earlier", sessionId: asked[0].sessionId, before: asked[0].before, messages: older });
  await page.locator(".tr-user", { hasText: "a cent off" }).waitFor({ state: "attached" });
  const moved = Math.abs((await divider.boundingBox()).y - top);
  const kept = await page.locator(".tr-text", { hasText: "once per invoice line" }).count();
  if (asked.length !== 1 || moved > 1 || kept !== 1) {
    throw new Error(`earlier messages: asked ${asked.length} times, the divider moved ${moved}px, the kept message shows ${kept} times`);
  }
  if ((await actions("a cent off")) !== 0 || (await actions("same rounding to refunds")) !== 1) {
    throw new Error("rewind and fork should show only after the last compaction");
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function searchSteps(page) {
  await page.keyboard.press("Meta+f");
  await page.getByLabel("Search conversation").fill("rejects NaN");
  await page.locator(".tr-output").waitFor();
  await page.locator(".tr-search-count", { hasText: "1 of 1" }).waitFor();
  await page.getByLabel("Search conversation").fill("subtract");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.locator(".tr-search-count", { hasText: "3 of" }).waitFor();
}

async function argusSearchSteps(page) {
  const { query, results } = fixture("search");
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator(".argus-search input").fill(query);
  await page.evaluate((message) => window.__harness.play([message]), { type: "searchResults", query, results });
  await page.keyboard.press("ArrowDown");
}

async function permissionSteps(page) {
  await page.getByLabel("Or tell Claude what to do instead").fill("Run only the unit tests");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("and skip e2e");
  await page.keyboard.press("Enter");
  const sent = await page.evaluate(() => window.__posted.filter((message) => message.type === "permission").at(-1));
  if (sent?.decision?.behavior !== "deny" || sent.decision.message !== "Run only the unit tests\nand skip e2e") {
    throw new Error(`unexpected permission decision: ${JSON.stringify(sent)}`);
  }
}

async function setupSteps(page) {
  await page.getByLabel("Add folder /work/acme-shared").uncheck();
  await page.getByRole("button", { name: "Update setup" }).click();
  const sent = await page.evaluate(() => window.__posted.filter((message) => message.type === "permission").at(-1));
  const wanted = { behavior: "allow", updatedInput: { folders: ["/work/acme-api"], instructions: "Work on a new branch per thread and open a draft PR when the checks pass.\nRun `yarn test` in the package you changed before reporting.\nAsk before touching the payments client." } };
  if (JSON.stringify(sent?.decision) !== JSON.stringify(wanted)) throw new Error(`unexpected setup decision: ${JSON.stringify(sent)}`);
}

async function questionSteps(page) {
  await page.locator(".perm-card.question").focus();
  await page.keyboard.press("1");
  await page.locator(".q-row", { hasText: "Use a dev vault" }).waitFor();
  await page.keyboard.press("1");
  await page.getByRole("button", { name: "+ Add a note to this answer" }).click();
  await page.getByLabel("Note for PRs").fill("stack PR2 on PR1");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("keep PR1 small");
  await page.keyboard.press("Enter");
  const sent = await page.evaluate(() => window.__posted.filter((message) => message.type === "permission").at(-1));
  const input = sent?.decision?.updatedInput;
  const prs = input?.questions?.[1]?.question ?? "";
  if (!prs.startsWith("Should the PRs be opened when done?") || input.answers[prs] !== "Draft PRs, no Slack (Recommended)" || input.annotations?.[prs]?.notes !== "stack PR2 on PR1\nkeep PR1 small" || Object.keys(input.answers).length !== 2) {
    throw new Error(`unexpected question answer: ${JSON.stringify(sent)}`);
  }
}

const SESSION_ID = "11111111-0000-4000-8000-000000000001";

async function threadPromptSteps(page) {
  const posted = (type) => page.evaluate((wanted) => window.__posted.filter((message) => message.type === wanted).at(-1), type);
  const bash = page.locator(".thread-prompt", { hasText: "Migrate payment client to v3" });
  await bash.getByRole("button", { name: "Allow once" }).click();
  const allowed = await posted("permission");
  if (allowed?.sessionId !== "t2" || allowed.id !== "tp-bash" || allowed.decision?.behavior !== "allow") throw new Error(`unexpected thread answer: ${JSON.stringify(allowed)}`);
  await page.locator(".thread-prompt", { hasText: "Draft release notes" }).getByRole("button", { name: "Approve, ask before edits" }).click();
  const mode = await posted("setPermissionMode");
  if (mode?.sessionId !== "t5" || mode.mode !== "default") throw new Error(`unexpected plan approval: ${JSON.stringify(mode)}`);
  await bash.getByRole("button", { name: "Open thread" }).click();
  const beside = await posted("showBeside");
  if (beside?.sessionId !== SESSION_ID || beside.threadId !== "t2") throw new Error(`unexpected open thread: ${JSON.stringify(beside)}`);
  await page.evaluate((ids) => window.__harness.play([{ type: "layout", view: "single", sessionIds: ids }]), [SESSION_ID, "t2"]);
  await page.locator(".chat-beside").waitFor();
  if ((await page.locator(".chat-main .thread-prompt").count()) !== 2) throw new Error("the card of the thread shown beside should be left out");
  await page.evaluate((ids) => window.__harness.play([{ type: "layout", view: "single", sessionIds: ids }]), [SESSION_ID]);
}


const panelMessage = (name) => ({ type: "panel", sessionId: SESSION_ID, panel: fixture("panels").panels[name] });
const panelBase = (name) => () => [...fixture("panels").base, panelMessage(name)];

async function actions(page) {
  return page.evaluate(() => window.__posted.filter((message) => message.type === "panelAction").map(({ kind, action, payload }) => ({ kind, action, payload })));
}

async function expectActions(page, expected) {
  const sent = await actions(page);
  if (JSON.stringify(sent) !== JSON.stringify(expected)) throw new Error(`unexpected panelAction messages: ${JSON.stringify(sent)} (wanted ${JSON.stringify(expected)})`);
}

const row = (page, name) => page.locator(".mcp-row", { has: page.locator(".mcp-name", { hasText: name }) });

async function mcpSteps(page) {
  await row(page, "acme-docs").getByRole("button", { name: "Reconnect" }).click();
  await row(page, "example-issues").getByRole("button", { name: "Authenticate" }).click();
  await row(page, "acme-search").getByRole("button", { name: "Disable" }).click();
  await row(page, "jane-notes").getByRole("button", { name: "Enable" }).click();
  await row(page, "acme-search").locator("summary").click();
  const signIn = row(page, "example-metrics");
  await signIn.getByRole("button", { name: "Open sign-in page again" }).click();
  await signIn.locator(".mcp-callback summary").click();
  await signIn.locator(".mcp-callback input").fill("http://localhost:4567/callback?code=abc&state=xyz");
  await signIn.getByRole("button", { name: "Submit" }).click();
  await page.getByRole("button", { name: "Refresh" }).click();
  await expectActions(page, [
    { kind: "mcp", action: "reconnect", payload: "acme-docs" },
    { kind: "mcp", action: "authenticate", payload: "example-issues" },
    { kind: "mcp", action: "disable", payload: "acme-search" },
    { kind: "mcp", action: "enable", payload: "jane-notes" },
    { kind: "mcp", action: "openSignIn" },
    { kind: "mcp", action: "submitCallback", payload: "http://localhost:4567/callback?code=abc&state=xyz" },
    { kind: "mcp", action: "refresh" }
  ]);
}

async function permissionsSteps(page) {
  await page.getByRole("tab", { name: /^Deny/ }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("tab", { name: /^Allow/ }).click();
  await page.getByPlaceholder("Bash(npm test:*)").fill("Bash(npm run lint:*)");
  if (!(await page.locator(".setp-add option", { hasText: "Project" }).isDisabled())) throw new Error("a settings file with invalid JSON can be picked for a new rule");
  await page.locator(".setp-add select").selectOption({ label: "User" });
  await page.locator(".setp-add").getByRole("button", { name: "Add" }).click();
  await page.getByRole("tab", { name: /^Folders/ }).click();
  await page.getByRole("button", { name: "Open file" }).first().click();
  await page.getByRole("tab", { name: /^Allow/ }).click();
  await expectActions(page, [
    { kind: "permissions", action: "remove", payload: { list: "deny", text: "Read(./.env)", file: "/work/orders/.claude/settings.json" } },
    { kind: "permissions", action: "add", payload: { list: "allow", text: "Bash(npm run lint:*)", file: "/Users/jane/.claude/settings.json" } },
    { kind: "permissions", action: "open", payload: { list: "folders", file: "/Users/jane/.claude/settings.json" } }
  ]);
  if ((await page.getByPlaceholder("Bash(npm test:*)").inputValue()) !== "") throw new Error("add box was not cleared");
}

async function hooksSteps(page) {
  await page.getByRole("button", { name: "Open file" }).first().click();
  await expectActions(page, [{ kind: "hooks", action: "open", payload: { file: "/work/orders/.claude/settings.json", event: "PreToolUse" } }]);
}

async function closeSteps(page) {
  await page.getByRole("button", { name: "Close" }).click();
  await page.locator(".cmdp").waitFor({ state: "detached" });
  // A refresh must not reopen a closed panel.
  await page.evaluate((messages) => window.__harness.play(messages), [{ ...panelMessage("loops-session"), refresh: true }]);
  if (await page.locator(".cmdp").count()) throw new Error("a refresh reopened a closed panel");
}

async function contextSteps(page) {
  await page.getByRole("button", { name: "Refresh" }).click();
  await expectActions(page, [{ kind: "context", action: "refresh" }]);
}

async function configSteps(page) {
  await page.locator(".cfg-row", { hasText: "autoCompactEnabled" }).getByRole("button", { name: "Off" }).click();
  await page.locator(".cfg-row", { hasText: "theme" }).locator("select").selectOption("light");
  await page.locator(".cfg-row", { hasText: "preferredNotifChannel" }).getByRole("button", { name: "Set" }).waitFor();
  await page.locator(".cfg-row", { hasText: "editorMode" }).locator("select").selectOption("vim");
  await page.getByPlaceholder("Search settings").fill("zzz");
  await page.locator(".cmdp-empty", { hasText: "No settings match" }).waitFor();
  await page.getByPlaceholder("Search settings").fill("");
  await expectActions(page, [
    { kind: "config", action: "set", payload: { key: "autoCompactEnabled", value: "false" } },
    { kind: "config", action: "set", payload: { key: "theme", value: "light" } },
    { kind: "config", action: "set", payload: { key: "editorMode", value: "vim" } }
  ]);
}

async function loopsSteps(page) {
  await page.getByRole("button", { name: "New loop" }).click();
  await page.getByRole("button", { name: "Delete" }).first().click();
  await expectActions(page, [
    { kind: "loops", action: "new" },
    { kind: "loops", action: "delete", payload: "a1b2c3d4" }
  ]);
  // The turn that deletes a loop ends with a refresh of the open panel.
  await page.evaluate((messages) => window.__harness.play(messages), [{ ...panelMessage("loops-session"), refresh: true }]);
  await page.getByText("Remind me to rebase the branch").waitFor();
}

async function daemonSteps(page) {
  await page.getByRole("button", { name: "Logs" }).click();
  await page.getByRole("button", { name: "Open config" }).click();
  await page.getByRole("button", { name: "Stop" }).click();
  await expectActions(page, [
    { kind: "daemon", action: "logs" },
    { kind: "daemon", action: "open-config" },
    { kind: "daemon", action: "stop" }
  ]);
}

async function headerSteps(page) {
  await page.locator(".hdr-mcp").click();
  await page.locator(".hdr-context").click();
  const sent = await page.evaluate(() => window.__posted.filter((message) => message.type === "send").map((message) => message.text));
  if (JSON.stringify(sent) !== JSON.stringify(["/mcp", "/context"])) throw new Error(`unexpected header sends: ${JSON.stringify(sent)}`);
}

const CHAT_PAGE = { html: "chat.html" };
const MOCHA = { plain: "#cdd6f4", keyword: "#cba6f7", control: "#cba6f7", function: "#89b4fa", type: "#f9e2af", string: "#a6e3a1", number: "#fab387", comment: "#9399b2", variable: "#cdd6f4", regexp: "#f5c2e7" };
const withCodeColors = (colors) => () => [{ type: "codeColors", colors }, ...fixture("code-theme").messages];
const CENTER_PAGE = { html: "center.html" };

const SCREENS = [
  { name: "chat", ...CHAT_PAGE, expect: { todos: ".tr-todos", diffCard: ".tr-diff", agent: ".tr-row strong", streaming: ".tr-cursor", cache: ".det-row[title=\"Prompt cache expires if idle\"]", effort: ".cmp-effort .on", details: ".det-section", agentsChip: ".hdr-agents", agentDots: ".hdr-agent-dots .hdr-dot" } },
  { name: "chat-narrow", ...CHAT_PAGE, width: 900, fixture: "chat", expect: { agentsChip: ".hdr-agents", header: ".chat-header" } },
  { name: "permission", ...CHAT_PAGE, steps: permissionSteps, expect: { permission: ".perm-card", command: ".perm-code", actions: ".perm-actions button" } },
  { name: "setup", ...CHAT_PAGE, steps: setupSteps, whatsNew: { file: "0.30.0-setup-recommendations.png", clip: (page) => [page.locator('.perm-card[aria-label="Setup recommendations"]')] }, expect: { card: '.perm-card[aria-label="Setup recommendations"]', items: ".setup-item", text: ".perm-code" } },
  { name: "chat-hc", ...CHAT_PAGE, theme: "hc", fixture: "chat", expect: { effort: ".cmp-effort .on", details: ".det-section" } },
  { name: "permission-hc", ...CHAT_PAGE, theme: "hc", fixture: "permission", steps: permissionSteps, expect: { permission: ".perm-card" } },
  { name: "question", ...CHAT_PAGE, steps: questionSteps, expect: { card: ".perm-card.question", answered: ".q-row", options: ".q-option", recommended: ".q-badge", receipt: ".tr-answer-list dd" } },
  { name: "plan-details", ...CHAT_PAGE, fixture: "plan", expect: { openPlan: '.det-file[title="Open plan"]' } },
  { name: "plan", ...CHAT_PAGE, steps: planSteps, whatsNew: { file: "0.16.0-plan-comment.png", clip: (page) => [page.locator(".plan-block li", { hasText: "Totals can shift" }), page.locator(".plan-comment")] }, expect: { planPane: ".plan-pane", planBlocks: ".plan-block", comment: ".plan-comment", approve: ".plan-foot button" } },
  { name: "review", ...CHAT_PAGE, steps: reviewSteps, expect: { overlay: ".review", threads: ".review-thread", answered: ".review-claude:not(.review-working)", inProgress: ".review-working", files: ".review-file" } },
  { name: "review-markdown", ...CHAT_PAGE, fixture: "review", steps: reviewMarkdownSteps, whatsNew: { file: "0.16.0-review-markdown.png", clip: (page) => [page.locator(".review-rendered table"), page.locator(".review-rendered .review-thread")] }, expect: { overlay: ".review", rendered: ".review-rendered table", changed: ".review-block-add", thread: ".review-rendered .review-thread" } },
  { name: "review-pr", ...CHAT_PAGE, messages: () => [...fixture("review").messages, ...fixture("review-pr").messages], steps: reviewPrSteps, expect: { overlay: ".review", prTab: '.review-tabs [aria-selected="true"]', files: ".review-file", deleted: ".review-k-del", gapCollapsed: ".review-gap", gapExpanded: ".review-line.review-k-ctx" } },
  { name: "grid", ...CHAT_PAGE, whatsNew: { file: "0.17.0-agents.png", clip: (page) => [page.locator(".grid-bar"), page.locator(".grid-tiles")] }, expect: { tiles: ".grid-tile", needsYou: ".grid-tile.needs", summary: ".grid-needs", groupName: ".grid-group", addAgent: ".add-agent.split" } },
  { name: "board", ...CENTER_PAGE, height: 1200, tab: "sessions", messages: () => fixture("board").messages, steps: boardSteps, whatsNew: { file: "0.25.0-needs-you.png", clip: (page) => [page.locator(".scol").first()] }, expect: { cards: ".row", permission: ".pending-code", question: ".pending-q", columns: ".scol", group: ".row.group", agents: ".row.group .agent", groupPending: ".row.group .agent-pending .pending-code", agentTimer: '.chip.timer[title*="branch worktree-agent-a9"]', waitingThread: ".row .thread-line" } },
  { name: "board-waiting-thread", ...CENTER_PAGE, width: 1900, height: 1200, tab: "sessions", messages: () => fixture("board").messages, steps: boardSteps, whatsNew: { file: "0.32.0-waiting-thread.png", clip: (page) => [page.locator(".row", { hasText: "Acme Rollout conversation" })] }, expect: { waitingThread: ".row .thread-line" } },
  { name: "board-hc", ...CENTER_PAGE, height: 1200, tab: "sessions", theme: "hc", messages: () => fixture("board").messages, steps: boardSteps, whatsNew: { file: "0.29.0-high-contrast.png", clip: (page) => [page.locator(".row", { hasText: "Migrate billing to ECS" }), page.locator(".row", { hasText: "Add dark mode toggle" })] }, expect: { cards: ".row", permission: ".pending-code", waitingThread: ".row .thread-line" } },
  { name: "board-move", ...CENTER_PAGE, height: 1200, tab: "sessions", messages: () => fixture("board").messages.map((message) => (message.message?.type === "sessions" ? { ...message, message: { ...message.message, projects: true } } : message)), steps: bulkMoveSteps, whatsNew: { file: "0.29.0-move-to-project.png", clip: (page) => [page.locator(".bulk-bar .mono"), page.locator("#bulk-clear")] }, expect: { bar: "#bulk-project", picked: ".row.picked" } },
  { name: "workflow", ...CHAT_PAGE, steps: workflowSteps, expect: { card: ".wf-card", pane: ".wf-pane", phases: ".wf-column", failed: ".wf-agent-failed", detail: ".wf-detail" } },
  { name: "workflow-conversation", ...CHAT_PAGE, fixture: "workflow", steps: workflowConversationSteps, expect: { conversation: ".wf-conversation", user: ".wf-conversation .tr-user", bash: ".wf-conversation .tr-bash-cmd" } },
  { name: "findings", ...CHAT_PAGE, steps: findingsSteps, expect: { card: ".tr-finding", file: ".tr-finding-file", severity: ".tr-sev", rows: ".tr-finding-rows dt", actions: ".tr-finding-actions button" } },
  { name: "text-only", ...CHAT_PAGE, steps: textOnlySteps, expect: { pill: '.tr-pill[aria-pressed="true"]', divider: ".tr-hidden", text: ".tr-text" } },
  { name: "details", ...CHAT_PAGE, steps: detailsSteps, whatsNew: { file: "0.20.0-compose.png", clip: (page) => [page.locator(".det-section", { hasText: "Docker Compose" })] }, expect: { limits: ".det-limit", warn: ".det-meter.warn", background: ".det-bg", output: ".det-bg-output", stop: ".det-bg-actions button[aria-label^=Stop]", finished: '.det-bg svg[aria-label="done"]', branch: ".det-bg-branch", report: '.det-bg-actions button[aria-label^="Show report"]' } },
  { name: "details-background", ...CHAT_PAGE, fixture: "details", steps: detailsSteps, whatsNew: { file: "0.27.0-background-agents.png", clip: (page) => [page.locator(".det-section", { hasText: "Background" })] }, expect: { background: ".det-bg" } },
  { name: "overview", ...CHAT_PAGE, fixture: "overview", messages: () => [...fixture("chat").messages, ...fixture("overview").messages], steps: overviewSteps, expect: { switcher: ".hdr-title .det-pick", tabs: ".ov-tabs [role=tab]", groups: ".ov-bar ~ .det .det-section", rows: ".ov-row", chips: ".ov-chips .det-chip", resolve: ".ov-row .det-diff" } },
  { name: "thread-prompts", ...CHAT_PAGE, height: 1500, fixture: "overview", messages: () => [...fixture("chat").messages, ...fixture("overview").messages, ...fixture("thread-prompts").messages], steps: threadPromptSteps, whatsNew: { file: "0.31.0-thread-prompts.png", clip: (page) => [page.locator(".thread-prompt").first()] }, expect: { cards: ".thread-prompt", command: ".thread-prompt .perm-code", question: ".thread-prompt .perm-card.question", plan: ".thread-prompt .perm-plan" } },
  { name: "overview-light", ...CHAT_PAGE, theme: "light", messages: () => [...fixture("chat").messages, ...fixture("overview").messages], fixture: "overview", expect: { rows: ".ov-row" } },
  { name: "overview-thread", ...CHAT_PAGE, width: 1700, fixture: "overview", messages: () => [...fixture("chat").messages, ...fixture("overview").messages, ...fixture("overview-thread").messages], whatsNew: { file: "0.28.0-projects.png", clip: (page) => [page.locator("body")] }, expect: { thread: ".chat-beside", head: ".beside-head .hdr-pill", reply: ".chat-beside .tr-text", composer: ".chat-beside .chat-composer", shown: ".ov-row.ov-shown" } },
  { name: "history", ...CHAT_PAGE, steps: historySteps, expect: { actions: ".tr-actions", usage: ".tr-usage", user: ".tr-user" } },
  ...[undefined, "light", "hc"].map((theme) => ({ name: `compacted${theme ? `-${theme}` : ""}`, ...CHAT_PAGE, height: 520, theme, fixture: "compacted", messages: () => [...fixture("history").messages, ...fixture("compacted").messages], steps: compactedSteps, whatsNew: theme ? undefined : { file: "0.32.0-earlier-messages.png", clip: (page) => [page.locator(".tr-card", { hasText: "src/total.ts" }), page.locator(".tr-user", { hasText: "same rounding to refunds" })] }, expect: { dividers: ".tr-compaction" } })),
  { name: "history-search", ...CHAT_PAGE, messages: () => fixture("history").messages, steps: searchSteps, expect: { search: ".tr-search", count: ".tr-search-count", output: ".tr-output", thinking: ".tr-thinking-body" } },
  { name: "working", ...CHAT_PAGE, expect: { working: ".tr-working", glyph: ".tr-working-glyph", meta: ".tr-working-meta" } },
  { name: "queue", ...CHAT_PAGE, messages: () => [...fixture("working").messages, ...fixture("queue").messages], steps: queueSteps, expect: { queue: ".queue", rows: ".queue-row", sent: ".queue-sent .queue-warn", editor: ".queue-edit", sendNow: ".queue-now" } },
  { name: "slash", ...CHAT_PAGE, steps: slashSteps, expect: { popup: '.cmp-suggest[aria-label="Commands"]', commands: ".cmp-command", hint: ".cmp-hint" } },
  { name: "shell-narrow", ...CHAT_PAGE, width: 900, fixture: "shell", messages: () => [...fixture("history").messages, ...fixture("shell").messages], whatsNew: { file: "0.15.0-shell.png", clip: (page) => [page.locator(".tr-card", { has: page.locator(".tr-bash-cmd", { hasText: "npm run lint" }) })] }, expect: { cards: ".tr-bash-cmd" } },
  { name: "shell", ...CHAT_PAGE, messages: () => [...fixture("history").messages, ...fixture("shell").messages], steps: shellSteps, expect: { mode: ".cmp-box[data-shell]", paths: ".cmp-option.mono", cards: ".tr-bash-cmd", running: ".tr-card .spinner" } },
  { name: "agents", ...CHAT_PAGE, fixture: "slash", steps: agentSteps, expect: { popup: '.cmp-suggest[aria-label="Agents"]', agents: ".cmp-option" } },
  { name: "agents-narrow", ...CHAT_PAGE, width: 900, fixture: "slash", steps: agentSteps, whatsNew: { file: "0.15.0-agents.png", clip: (page) => [page.locator(".cmp-suggest"), page.locator(".cmp-box")] }, expect: { popup: '.cmp-suggest[aria-label="Agents"]' } },
  { name: "paste", ...CHAT_PAGE, steps: pasteSteps, expect: { chips: ".cmp-chip.mono", note: ".cmp-note" } },
  { name: "aside", ...CHAT_PAGE, messages: () => fixture("chat").messages, steps: asideSteps, expect: { panel: ".aside-panel", questions: ".aside-question", answer: ".aside-answer pre", streaming: ".aside-answer[aria-busy=\"true\"]", form: ".aside-form button" } },
  { name: "panel-mcp", ...CHAT_PAGE, fixture: "panels", messages: panelBase("mcp"), steps: mcpSteps, expect: { panel: ".cmdp", failed: ".mcp-dot-failed", needsAuth: ".mcp-dot-needs-auth", error: ".mcp-error", tools: ".mcp-tools li", destructive: ".mcp-badge-destructive", disabled: ".mcp-dot-disabled", signIn: ".mcp-signin" } },
  { name: "panel-mcp-narrow", ...CHAT_PAGE, width: 900, fixture: "panels", messages: panelBase("mcp"), whatsNew: { file: "0.15.0-mcp-authenticate.png", clip: (page) => [row(page, "example-metrics")] }, expect: { panel: ".cmdp", failed: ".mcp-dot-failed", error: ".mcp-error" } },
  { name: "panel-mcp-light", ...CHAT_PAGE, theme: "light", fixture: "panels", messages: panelBase("mcp"), expect: { panel: ".cmdp", failed: ".mcp-dot-failed" } },
  { name: "panel-mcp-empty", ...CHAT_PAGE, fixture: "panels", messages: panelBase("mcp-empty"), expect: { panel: ".cmdp", empty: ".cmdp-empty" } },
  { name: "panel-closed", ...CHAT_PAGE, fixture: "panels", messages: panelBase("mcp-empty"), steps: closeSteps, expect: { details: ".det-section" } },
  { name: "panel-permissions", ...CHAT_PAGE, fixture: "panels", messages: panelBase("permissions"), steps: permissionsSteps, expect: { panel: ".cmdp", tabs: ".setp-tab", error: ".setp-error", rows: ".setp-row", add: ".setp-add input", files: ".setp-h" } },
  { name: "panel-permissions-narrow", ...CHAT_PAGE, width: 900, fixture: "panels", messages: panelBase("permissions"), expect: { panel: ".cmdp", tabs: ".setp-tab", error: ".setp-error", add: ".setp-add input" } },
  { name: "panel-hooks", ...CHAT_PAGE, fixture: "panels", messages: panelBase("hooks"), steps: hooksSteps, expect: { error: ".setp-error", rows: ".setp-row", heading: ".setp-h" } },
  { name: "panel-context", ...CHAT_PAGE, fixture: "panels", messages: panelBase("context"), steps: contextSteps, expect: { panel: ".cmdp", total: ".up-total", stack: ".up-stack > div", legend: ".up-legend li", sub: ".up-sub" } },
  { name: "panel-usage", ...CHAT_PAGE, fixture: "panels", messages: panelBase("usage"), expect: { panel: ".cmdp", windows: ".up-window", warn: ".up-track.warn", danger: ".up-track.danger", session: ".up-legend li", shares: ".up-share", periods: ".up-sub" } },
  { name: "panel-usage-narrow", ...CHAT_PAGE, width: 900, fixture: "panels", messages: panelBase("usage"), expect: { panel: ".cmdp", windows: ".up-window" } },
  { name: "panel-usage-basic", ...CHAT_PAGE, fixture: "panels", messages: panelBase("usage-basic"), expect: { panel: ".cmdp", note: ".cmdp-empty" } },
  { name: "panel-config", ...CHAT_PAGE, fixture: "panels", messages: panelBase("config"), steps: configSteps, expect: { panel: ".cmdp", search: ".cfg-search", rows: ".cfg-row", on: ".cfg-on", select: "select.cfg-input" } },
  { name: "panel-skills", ...CHAT_PAGE, fixture: "panels", messages: panelBase("skills"), expect: { panel: ".cmdp", skills: ".up-skills li", tokens: ".up-skill-head .up-num" } },
  { name: "panel-skills-notokens", ...CHAT_PAGE, fixture: "panels", messages: panelBase("skills-notokens"), expect: { note: ".up-note", skills: ".up-skills li" } },
  { name: "panel-loops", ...CHAT_PAGE, fixture: "panels", messages: panelBase("loops"), steps: loopsSteps, expect: { panel: ".cmdp", rows: ".loops-row", unknown: ".cmdp-empty" } },
  { name: "panel-loops-session", ...CHAT_PAGE, fixture: "panels", messages: panelBase("loops-session"), expect: { rows: ".loops-row", none: ".cmdp-empty" } },
  { name: "panel-daemon", ...CHAT_PAGE, fixture: "panels", messages: panelBase("daemon"), steps: daemonSteps, expect: { state: ".daemon-dot.on", fields: ".daemon-fields dt", raw: ".daemon-raw", actions: ".daemon-actions button", configured: ".daemon-title" } },
  { name: "panel-daemon-off", ...CHAT_PAGE, fixture: "panels", messages: panelBase("daemon-off"), expect: { state: ".daemon-dot", raw: ".daemon-raw", actions: ".daemon-actions button" } },
  { name: "header-chips", ...CHAT_PAGE, fixture: "panels", messages: () => fixture("panels").header, steps: headerSteps, whatsNew: { file: "0.24.0-sign-in.png", clip: (page) => [page.locator(".hdr-signin"), page.locator(".hdr-mcp")] }, expect: { header: ".chat-header", mcp: ".hdr-mcp", context: ".hdr-context", remote: ".hdr-pr" } },
  { name: "command-output", ...CHAT_PAGE, fixture: "panels", messages: () => fixture("panels").cmdout, expect: { table: "pre.tr-cmdout", markdown: ".tr-text table" } },
  { name: "widget", html: "mermaid.html", steps: widgetSteps, cspBlocks: true, whatsNew: { file: "0.21.0-widget.png", clip: (page) => [page.locator(".tr-user").last(), page.locator(".html-widget")] }, expect: { card: ".html-widget", frame: ".html-widget iframe" } },
  { name: "mermaid", html: "mermaid.html", steps: mermaidSteps, expect: { diagrams: ".mermaid-diagram:not([hidden]) svg", toggle: ".mermaid-toggle:not([hidden])", error: ".mermaid-error:not([hidden])", fallback: ".mermaid-block[data-state=error] .code-block" } },
  { name: "plugins", ...CENTER_PAGE, tab: "plugins", whatsNew: { file: "0.24.0-plugins.png", clip: (page) => [page.locator(".plugin").first(), page.locator(".plugin").nth(1)] }, messages: () => [{ type: "tab", tab: "plugins", message: fixture("plugins").plugins }], expect: { cards: ".plugin", install: "[data-install]", uninstall: "[data-uninstall]" } },
  { name: "projects", ...CENTER_PAGE, tab: "projects", messages: () => [{ type: "tab", tab: "projects", message: fixture("projects").projects }], steps: projectsSteps, expect: { rows: ".pj-row", waiting: ".pj-row.col-needs-you", create: "#pj-new" } },
  { name: "memory", ...CENTER_PAGE, tab: "memory", messages: () => [{ type: "tab", tab: "memory", message: fixture("plugins").memory }], expect: { rows: ".memory", problems: ".sync-error", unlink: "[data-unlink]" } },
  { name: "settings", ...CENTER_PAGE, tab: "settings", messages: () => [settingsMessage()], expect: { groups: ".setting-group", settings: ".setting" } },
  { name: "search", ...CHAT_PAGE, fixture: "chat", steps: argusSearchSteps, whatsNew: { file: "0.20.0-search.png", clip: (page) => [page.locator(".argus-search-box")] }, expect: { box: ".argus-search-box", groups: ".argus-search-group", rows: ".argus-search-row", selected: ".argus-search-row.selected", marks: ".argus-search mark" } },
  { name: "search-center", ...CENTER_PAGE, tab: "sessions", messages: () => fixture("board").messages, steps: argusSearchSteps, expect: { box: ".argus-search-box", rows: ".argus-search-row" } },
  { name: "search-light", ...CHAT_PAGE, theme: "light", fixture: "chat", steps: argusSearchSteps, expect: { box: ".argus-search-box" } },
  { name: "code-colors", ...CHAT_PAGE, fixture: "code-theme", messages: withCodeColors(MOCHA), whatsNew: { file: "0.28.0-theme-colors.png", clip: (page) => [page.locator(".tr-diff"), page.locator(".code-block")] }, expect: { block: ".code-block pre .hljs-keyword", diff: ".tr-diff" } },
  // The chat UI package in a plain web page, with the features that need a local Claude Code turned off.
  { name: "chat-ui", html: "chat-ui.html", fixture: "chat", lib: true, expect: { reply: ".tr-text", composer: ".chat-composer", details: ".det-section" }, absent: { askAside: ".hdr-end button[aria-label=\"Ask aside\"]", review: "button[aria-label=\"Review changes\"]", archive: "button[aria-label=\"Archive\"]", rename: ".hdr-rename", addFile: "button[aria-label=\"Add file\"]", mode: "select[aria-label=\"Permission mode\"]", fork: "button[aria-label=\"Fork from here\"]" } },
  { name: "chat-ui-mermaid", html: "chat-ui.html", fixture: "mermaid", lib: true, steps: mermaidSteps, expect: { diagrams: ".mermaid-diagram:not([hidden]) svg", toggle: ".mermaid-toggle:not([hidden])", error: ".mermaid-error:not([hidden])" } },
  { name: "code-colors-light-default", ...CHAT_PAGE, theme: "light", fixture: "code-theme", messages: withCodeColors(null), expect: { block: ".code-block pre .hljs-keyword", diff: ".tr-diff" } }
];

async function shoot(browser, screen, errors) {
  const context = await browser.newContext({ viewport: { width: screen.width ?? 1440, height: screen.height ?? 900 }, deviceScaleFactor: WHATS_NEW ? 2 : 1 });
  const page = await context.newPage();
  const fail = (text) => errors.push(`${screen.name}: ${text}`);
  page.on("console", (message) => message.type() === "error" && !(screen.cspBlocks && /Content Security Policy/.test(message.text())) && fail(`console error: ${message.text()}`));
  page.on("pageerror", (error) => fail(`page error: ${error.message}`));
  page.on("requestfailed", (request) => !(screen.cspBlocks && request.failure()?.errorText === "csp") && fail(`request failed: ${request.url()}`));

  const tab = screen.tab;
  await page.addInitScript(`window.__SNAPSHOT_NOW = ${NOW};${tab ? `window.__argusTabs = ${JSON.stringify(TABS)}; window.__argusActive = ${JSON.stringify(tab)};` : ""}`);
  await page.goto(pathToFileURL(path.join(root, "scripts", "snapshots", screen.html)).href);
  if (screen.lib) {
    // file:// pages can't import modules, so the built package goes in inline.
    const lib = readFileSync(path.join(root, "chat-ui", "dist", "index.js"), "utf8").replace(/^\/\/# sourceMappingURL=.*$/m, "");
    const off = Object.fromEntries(["rewind", "fork", "shell", "fileMentions", "agentMentions", "slashCommands", "review", "aside", "rename", "archive", "addAgent", "permissionModes", "modelPicker"].map((key) => [key, false]));
    await page.addScriptTag({ type: "module", content: `${lib}
const api = acquireVsCodeApi();
const chat = mountChat(document.getElementById("root"), { host: { post: (message) => api.postMessage(message) }, features: ${JSON.stringify(off)}, mermaidUrl: ${JSON.stringify(pathToFileURL(path.join(root, "chat-ui", "dist", "mermaid.js")).href)} });
window.addEventListener("message", (event) => chat.receive(event.data));` });
  }
  const data = tab ? undefined : fixture(screen.fixture ?? screen.name);
  if (tab) {
    const mark = readFileSync(path.join(root, "media", "logo-mono.svg"), "utf8").replace(/<title>.*?<\/title>/s, "").replace('width="24" height="24"', 'width="16" height="16"');
    await page.evaluate((svg) => (document.querySelector(".mark").innerHTML = `<span>${svg}</span>Argus`), mark);
  }
  if (screen.theme === "light") {
    await page.addStyleTag({ content: LIGHT_THEME });
    await page.evaluate(() => document.body.classList.replace("vscode-dark", "vscode-light"));
  }
  if (screen.theme === "hc") {
    await page.addStyleTag({ content: HC_THEME });
    await page.evaluate(() => document.body.classList.replace("vscode-dark", "vscode-high-contrast"));
  }
  await page.evaluate((messages) => window.__harness.play(messages), screen.messages ? screen.messages() : data.messages);
  await screen.steps?.(page, data);
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);

  const counts = {};
  for (const [label, selector] of Object.entries(screen.expect)) {
    counts[label] = await page.locator(selector).count();
    if (counts[label] === 0) fail(`missing ${label} (${selector})`);
  }
  for (const [label, selector] of Object.entries(screen.absent ?? {})) {
    if ((await page.locator(selector).count()) > 0) fail(`${label} should be hidden (${selector})`);
  }
  const loading = await page.evaluate(() => /Loading/.test(document.body.innerText));
  if (loading) fail("a loading placeholder is visible");

  const file = path.join(outDir, `${screen.name}.png`);
  await page.screenshot({ path: file, animations: "disabled", caret: "hide" });
  console.log(`${screen.name.padEnd(10)} ${Object.entries(counts).map(([label, count]) => `${label}=${count}`).join(" ")} -> ${path.relative(root, file)}`);
  if (WHATS_NEW) {
    const boxes = await Promise.all(screen.whatsNew.clip(page).map((locator) => locator.first().boundingBox()));
    const x = Math.min(...boxes.map((box) => box.x));
    const y = Math.min(...boxes.map((box) => box.y));
    const clip = { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
    const crop = path.join(whatsNewDir, screen.whatsNew.file);
    await page.screenshot({ path: crop, clip, animations: "disabled", caret: "hide" });
    console.log(`  what's new -> ${path.relative(root, crop)}`);
  }
  await context.close();
}

if (!existsSync(path.join(root, "out", "chat", "webview.js"))) {
  console.error("out/chat/webview.js is missing: run `node scripts/build-chat.mjs` first.");
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
mkdirSync(whatsNewDir, { recursive: true });
const browser = await chromium.launch();
const errors = [];
try {
  for (const screen of SCREENS.filter((entry) => !WHATS_NEW || entry.whatsNew)) {
    await shoot(browser, screen, errors).catch((error) => errors.push(`${screen.name}: ${error.message.split("\n")[0]}`));
  }
} finally {
  await browser.close();
}
if (errors.length > 0) {
  console.error(`\n${errors.length} problem(s):\n${errors.map((line) => `  ${line}`).join("\n")}`);
  process.exit(1);
}
