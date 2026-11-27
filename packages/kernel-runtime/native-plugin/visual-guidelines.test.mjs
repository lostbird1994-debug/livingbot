import assert from "node:assert/strict";
import { test } from "node:test";
import { registerVisualGuidelines, visualGuidelines, visualModules } from "./visual-guidelines.mjs";

test("visual guide protocol accepts arrays, encoded arrays and module lists without unknown modules", () => {
  assert.deepEqual(visualModules(["interactive", "diagram", "diagram"]), [
    "diagram",
    "interactive",
  ]);
  assert.deepEqual(visualModules('["diagram","interactive"]'), ["diagram", "interactive"]);
  assert.deepEqual(visualModules("diagram, interactive"), ["diagram", "interactive"]);
  assert.throws(() => visualModules(["unknown"]));
});

test("native diagram guidance works offline without private guide resources", async () => {
  let tool;
  registerVisualGuidelines({
    on() {},
    registerTool(value) {
      tool = value;
    },
  });
  assert.equal(tool.name, "widget_guidelines");
  const result = await tool.execute("test", { modules: ["diagram"] });
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.type, "visualizer_read_me_result");
  assert.equal(payload.content, await visualGuidelines(["diagram"]));
  assert.ok(payload.content.length > 100);
});

test("visualization decision guidance is added to every prompt build", async () => {
  let buildPrompt;
  registerVisualGuidelines({
    on(event, handler) {
      if (event === "before_prompt_build") buildPrompt = handler;
    },
    registerTool() {},
  });

  const result = await buildPrompt();
  assert.match(result.appendSystemContext, /介绍、讲解或理解一个主题/);
  assert.match(result.appendSystemContext, /不要硬画/);
  assert.match(result.appendSystemContext, /show_figure/);
  assert.match(result.appendSystemContext, /show_widget（pin=true）/);
});
