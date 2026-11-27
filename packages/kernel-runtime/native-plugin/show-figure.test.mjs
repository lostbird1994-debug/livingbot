import assert from "node:assert/strict";
import { test } from "node:test";
import { figureFence, markupIssue, prepareFigure, registerShowFigure } from "./show-figure.mjs";

const svg = '<svg viewBox="0 0 680 120" xmlns="http://www.w3.org/2000/svg">' +
  '<rect x="24" y="24" width="200" height="64" fill="var(--color-background-secondary)" stroke="var(--color-border-primary)"/>' +
  '<text x="40" y="60" fill="var(--color-text-primary)">触发</text></svg>';

test("the fence parses back into the visual the reply renderer expects", () => {
  const prepared = prepareFigure({ title: "流程", code: svg, loadingMessages: ["准备数据", "开始绘制"] });
  const body = prepared.markdown.split("\n").slice(1, -1).join("\n");
  const visual = JSON.parse(body);
  assert.equal(visual.kind, "widget");
  assert.equal(visual.version, 1);
  assert.equal(visual.format, "svg");
  assert.equal(visual.code, svg);
  assert.deepEqual(visual.loadingMessages, ["准备数据", "开始绘制"]);
  assert.ok(prepared.markdown.startsWith("```livingbot-visual\n"));
});

test("markup that would render wrong is refused before it reaches the reply", () => {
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

test("a rejected figure says how to fix it instead of drawing nothing", () => {
  assert.match(prepareFigure({ title: "", code: svg }).error, /title/);
  assert.match(prepareFigure({ title: "x", code: "" }).error, /source/);
  assert.match(prepareFigure({ title: "x", code: svg.replace("680", "100") }).error, /680/);
  assert.match(prepareFigure({ title: "x", code: svg.replace("--color-text-primary", "--ink") }).error, /--ink/);
});

test("the tool hands the fence to the model and registers under its own name", async () => {
  let tool;
  registerShowFigure({ registerTool: (value) => { tool = value; } });
  assert.equal(tool.name, "show_figure");
  const result = await tool.execute("call-1", { title: "流程", title2: undefined, code: svg });
  const text = result.content[0].text;
  assert.ok(text.includes("```livingbot-visual"));
  assert.equal(text.includes("```livingbot-visual"), true);
  assert.equal(figureFence({ title: "t", code: "<b>x</b>", messages: [] }).includes('"format":"html"'), true);
});
