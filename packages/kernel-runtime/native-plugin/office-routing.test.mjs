import assert from "node:assert/strict";
import { test } from "node:test";
import { registerOfficeRouting } from "./office-routing.mjs";

test("office routing is always injected as a concise skill dispatch rule", async () => {
  let buildPrompt;
  registerOfficeRouting({
    on(event, handler) {
      if (event === "before_prompt_build") buildPrompt = handler;
    },
  });

  const result = await buildPrompt();
  assert.match(result.appendSystemContext, /读取匹配的技能/);
  assert.match(result.appendSystemContext, /local-office-tables/);
  assert.match(result.appendSystemContext, /local-office-documents/);
  assert.match(result.appendSystemContext, /local-office-html/);
  assert.match(result.appendSystemContext, /local-office-pdf/);
  assert.match(result.appendSystemContext, /local-office-pptx/);
  assert.match(result.appendSystemContext, /不得用通用文件工具或临时脚本绕过/);
  assert.match(result.appendSystemContext, /当前上下文列出的可用技能与工具/);
  assert.match(result.appendSystemContext, /需要落盘交付的 HTML/);
  assert.match(result.appendSystemContext, /聊天内图示和交互组件遵循可视化规则/);
  assert.doesNotMatch(result.appendSystemContext, /formula recalculation|read-back verification|overwrite originals/);
  assert.match(result.appendSystemContext, /具体校验、交付和失败处理由对应技能定义/);
});
