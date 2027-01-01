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

test("the shipped guide is the real one, not the offline outline", async () => {
  const text = await visualGuidelines(["diagram"]);
  assert.match(text, /Visualizer Core Design System/);
  assert.match(text, /Box width formula/);
  assert.match(text, /class="node c-blue"/);
  assert.doesNotMatch(text, /^# 内联图/, "a missing resource must not silently fall back");
});

test("every module combination the tool accepts returns its own section", async () => {
  for (const modules of [[], ["diagram"], ["mockup"], ["interactive"], ["chart"], ["diagram", "interactive"]]) {
    const text = await visualGuidelines(modules);
    assert.ok(text.length > 500, modules.join(","));
  }
});

test("every guide combination allows local images in private widgets and keeps group documents closed", async () => {
  const mods = ["art", "chart", "diagram", "interactive", "mockup"];
  for (let mask = 0; mask < 1 << mods.length; mask += 1) {
    const modules = mods.filter((_, i) => mask & (1 << i));
    const text = await visualGuidelines(modules);
    assert.match(text, /private widgets may reference local images directly/, modules.join(","));
    assert.match(text, /Feishu and shared-group documents never resolve local paths/, modules.join(","));
    assert.match(text, /Network image URLs remain blocked/, modules.join(","));
    assert.doesNotMatch(text, /Read or download the image, then inline it as base64/, modules.join(","));
  }
});

test("native diagram guidance works offline without private guide resources", async () => {
  let tool;
  registerVisualGuidelines({
    on() {},
    registerTool(value) {
      tool = value;
    },
  });
  const built = tool.create({ runId: "run-guidelines", agentId: "a", sessionKey: "s" });
  assert.equal(built.name, "widget_guidelines");
  const result = await built.execute("test", { modules: ["diagram"] });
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
  assert.match(result.appendSystemContext, /<instructions_for_visualizer>/);
  assert.match(result.appendSystemContext, /拿不准就画/);
  assert.match(result.appendSystemContext, /<visualizer_examples>/);
  assert.match(result.appendSystemContext, /show_figure/);
  assert.match(result.appendSystemContext, /show_widget/);
  assert.match(result.appendSystemContext, /每次现读/);
  assert.match(result.appendSystemContext, /dispatch_action/);
  assert.match(result.appendSystemContext, /pin: true/);
  assert.match(result.appendSystemContext, /session:report/);
  assert.match(result.appendSystemContext, /拿不准时/);
  assert.match(result.appendSystemContext, /NO_REPLY/);
  assert.doesNotMatch(result.appendSystemContext, /不要硬画/);
});

test("creating a new board component must go through interview, design and super-admin review", async () => {
  let buildPrompt;
  registerVisualGuidelines({
    on(event, handler) {
      if (event === "before_prompt_build") buildPrompt = handler;
    },
    registerTool() {},
  });

  const { appendSystemContext } = await buildPrompt();
  assert.match(appendSystemContext, /# 新建看板组件：先评审，再动手（强制）/);
  assert.match(appendSystemContext, /ask_user/);
  assert.match(appendSystemContext, /widget_guidelines/);
  assert.match(appendSystemContext, /livingbot_design_review/);
  assert.match(appendSystemContext, /静态预览 HTML/);
  // Small edits to an existing component skip the review.
  assert.match(appendSystemContext, /只有\*\*新建\*\*走这个流程/);
  assert.doesNotMatch(appendSystemContext, /livingbot_design_letter/);
});
