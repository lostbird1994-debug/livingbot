import assert from "node:assert/strict";
import test from "node:test";
import {
  PROMPT_BODY_MAX,
  PromptInputError,
  cleanPromptName,
  countPromptUse,
  patchPrompt,
  promptNameFromBody,
  readPromptBody,
  sortPrompts,
  type Prompt,
} from "./prompts.ts";

function prompt(overrides: Partial<Prompt> & { id: string }): Prompt {
  return {
    name: overrides.id,
    body: "正文",
    pinned: false,
    uses: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

test("auto name collapses whitespace and cuts at 12 characters", () => {
  assert.equal(promptNameFromBody("帮我用批判性视角审稿"), "帮我用批判性视角审稿");
  assert.equal(
    promptNameFromBody("帮我用批判性视角把这篇稿子审一遍"),
    "帮我用批判性视角把这篇稿…",
  );
  assert.equal(
    promptNameFromBody("  第一行\n\n第二行  继续写很多很多字"),
    "第一行 第二行 继续写很…",
  );
  assert.equal(promptNameFromBody("  "), "未命名提示词");
});

test("body is required and bounded", () => {
  assert.equal(readPromptBody("  写点什么  "), "写点什么");
  assert.throws(() => readPromptBody("   "), PromptInputError);
  assert.throws(() => readPromptBody(42), PromptInputError);
  assert.throws(() => readPromptBody("字".repeat(PROMPT_BODY_MAX + 1)), PromptInputError);
});

test("name falls back to body when absent or blank", () => {
  assert.equal(cleanPromptName(undefined, "用费曼的方式讲清楚"), "用费曼的方式讲清楚");
  assert.equal(cleanPromptName("   ", "用费曼的方式讲清楚"), "用费曼的方式讲清楚");
  assert.equal(cleanPromptName(" 费曼讲解 ", "x"), "费曼讲解");
  assert.throws(() => cleanPromptName("名".repeat(61), "x"), PromptInputError);
});

test("sort puts pinned first, then most used, then newest", () => {
  const sorted = sortPrompts([
    prompt({ id: "a", uses: 2, updatedAt: 5 }),
    prompt({ id: "b", pinned: true, uses: 0, updatedAt: 1 }),
    prompt({ id: "c", uses: 9, updatedAt: 3 }),
    prompt({ id: "d", uses: 2, updatedAt: 8 }),
  ]);
  assert.deepEqual(
    sorted.map((p) => p.id),
    ["b", "c", "d", "a"],
  );
});

test("patch only touches given fields", () => {
  const original = prompt({ id: "a", name: "旧名", body: "旧正文", pinned: false, updatedAt: 10 });
  const renamed = patchPrompt(original, { name: "新名" }, 20);
  assert.equal(renamed.name, "新名");
  assert.equal(renamed.body, "旧正文");
  assert.equal(renamed.pinned, false);
  assert.equal(renamed.updatedAt, 20);

  const pinned = patchPrompt(original, { pinned: true }, 30);
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.name, "旧名");

  assert.throws(() => patchPrompt(original, { body: "" }, 40), PromptInputError);
  assert.throws(() => patchPrompt(original, { pinned: "yes" }, 40), PromptInputError);
});

test("using a prompt increments uses and respects the cap", () => {
  const used = countPromptUse(prompt({ id: "a", uses: 3 }), 99);
  assert.equal(used.uses, 4);
  assert.equal(used.updatedAt, 99);
  const capped = countPromptUse(prompt({ id: "a", uses: Number.MAX_SAFE_INTEGER }), 99);
  assert.equal(capped.uses, 1_000_000);
});
