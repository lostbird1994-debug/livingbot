import assert from "node:assert/strict";
import { test } from "node:test";
import { figureFence, markupIssue, prepareFigure, registerShowFigure } from "./show-figure.mjs";
import { markGuidelinesRead } from "./visual-guidelines.mjs";

const svg = '<svg viewBox="0 0 680 120" xmlns="http://www.w3.org/2000/svg">' +
  '<rect x="24" y="24" width="200" height="64" fill="var(--color-background-secondary)" stroke="var(--color-border-primary)"/>' +
  '<text x="40" y="60" fill="var(--color-text-primary)">触发</text></svg>';
const endpoint = new URL("http://127.0.0.1:1/api/kernel/conversation-context");
const token = "t".repeat(32);

function toolFor(runId) {
  let registration;
  registerShowFigure({ registerTool: (value) => { registration = value; } }, endpoint, token);
  return registration.create({ runId, agentId: "a", sessionKey: "s" });
}

test("the reply carries only a reference, never the drawing", () => {
  const markdown = figureFence({ title: "流程", description: "流程", ref: "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab", messages: ["准备数据"] });
  const body = JSON.parse(markdown.split("\n").slice(1, -1).join("\n"));
  assert.equal(body.kind, "figure");
  assert.equal(body.ref, "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab");
  assert.equal(body.code, undefined);
  assert.deepEqual(body.loadingMessages, ["准备数据"]);
  assert.ok(markdown.length < 300, "a reference stays far below any text cap");
});

test("markup that would render wrong is refused before it is stored", () => {
  assert.equal(markupIssue(svg, "svg"), undefined);
  assert.match(markupIssue('<svg viewBox="0 0 680 120"><rect fill="var(--nope)"/></svg>', "svg"), /--nope/);
  assert.equal(markupIssue('<svg viewBox="0 0 680 120"><rect fill="var(--color-text-primary, #000)"/></svg>', "svg"), undefined);
  assert.equal(markupIssue('<svg viewBox="0 0 680 120"><rect style="--lane:#888;fill:var(--lane)"/></svg>', "svg"), undefined);
  assert.equal(markupIssue("<p>x</p>", "html"), undefined);
  assert.match(markupIssue("<!doctype html><p>x</p>", "html"), /wrappers/);
  assert.match(markupIssue("<p>localStorage</p>", "html"), /storage/);
  assert.match(markupIssue("<p style='position:fixed'>x</p>", "html"), /fixed/);
  assert.match(markupIssue('<svg viewBox="0 0 100 50"></svg>', "svg"), /680/);
});

test("a rejected call says how to fix it instead of drawing nothing", () => {
  assert.match(prepareFigure({ title: "", code: svg }).error, /title/);
  assert.match(prepareFigure({ title: "x", code: "" }).error, /source/);
  assert.match(prepareFigure({ title: "x", code: svg.replace("680", "100") }).error, /680/);
  assert.match(prepareFigure({ title: "x", code: svg.replace("--color-text-primary", "--ink") }).error, /--ink/);
});

test("a large drawing is accepted: it no longer travels through the reply", () => {
  const big = '<svg viewBox="0 0 680 1600">' + '<rect x="1" y="1" width="9" height="9"/>'.repeat(400) + "</svg>";
  const prepared = prepareFigure({ title: "大图", code: big });
  assert.equal(prepared.error, undefined);
  assert.ok(prepared.figure.code.length > 6_000);
});

test("the tool stores the drawing and hands the model the reference", async (t) => {
  const posted = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    posted.push({ url: String(url), body: JSON.parse(String(init.body)), auth: init.headers.authorization });
    return new Response(JSON.stringify({ id: "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab" }), { status: 201 });
  };
  t.after(() => { globalThis.fetch = original; });
  const tool = toolFor("run-1");
  assert.equal(tool.name, "show_figure");
  markGuidelinesRead("run-1");
  const result = await tool.execute("call-1", { title: "流程", code: svg });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, "http://127.0.0.1:1/api/kernel/figures");
  assert.equal(posted[0].body.format, "svg");
  assert.equal(posted[0].auth, `Bearer ${token}`);
  assert.equal(result.details.livingbotFigure.id, "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab");
  assert.equal(result.details.livingbotFigure.title, "流程");
  assert.equal(result.content[0].text.includes("```"), false, "the model never copies the drawing");
});

test("a failed store returns a retryable message instead of a broken fence", async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("nope", { status: 500 });
  t.after(() => { globalThis.fetch = original; });
  const tool = toolFor("run-2");
  markGuidelinesRead("run-2");
  const result = await tool.execute("call-1", { title: "流程", code: svg });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /重试/);
  assert.equal(result.details, undefined);
});

test("a drawing is refused until this run loaded the guide", async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ id: "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab" }), { status: 201 });
  t.after(() => { globalThis.fetch = original; });
  const tool = toolFor("run-unread");
  const refused = await tool.execute("call-9", { title: "流程", code: svg });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /widget_guidelines/);
  markGuidelinesRead("run-unread");
  const accepted = await tool.execute("call-10", { title: "流程", code: svg });
  assert.notEqual(accepted.isError, true);
});

test("another run's guide read does not unlock this run", async () => {
  markGuidelinesRead("run-other");
  const tool = toolFor("run-new");
  const refused = await tool.execute("call-11", { title: "流程", code: svg });
  assert.equal(refused.isError, true);
});
