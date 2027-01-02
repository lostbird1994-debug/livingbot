/**
 * 提示词库：用户收藏的提问片段，全局一份，用来在任何会话里随手调出。
 * 纯函数在这里，HTTP 外壳在 apps/workbench/src/prompts-http.ts。
 */

export type Prompt = {
  id: string;
  name: string;
  body: string;
  pinned: boolean;
  uses: number;
  createdAt: number;
  updatedAt: number;
};

export const PROMPT_NAME_MAX = 60;
export const PROMPT_BODY_MAX = 20_000;
export const PROMPT_USES_MAX = 1_000_000;

/** 标题留空时用正文开头自动起名：空白折叠，取前 12 个字。 */
export function promptNameFromBody(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  if (!chars.length) return "未命名提示词";
  return chars.length > 12 ? `${chars.slice(0, 12).join("")}…` : chars.join("");
}

export class PromptInputError extends Error {}

/** 正文必填；超长直接拒绝，避免把整份文档塞进提示词库。 */
export function readPromptBody(value: unknown): string {
  if (typeof value !== "string") throw new PromptInputError("正文不能为空");
  const body = value.trim();
  if (!body) throw new PromptInputError("正文不能为空");
  if (body.length > PROMPT_BODY_MAX) throw new PromptInputError("正文太长了，最多 20000 字");
  return body;
}

/** 标题可空，空的时候从正文生成。 */
export function cleanPromptName(value: unknown, body: string): string {
  if (value === undefined || value === null) return promptNameFromBody(body);
  if (typeof value !== "string") throw new PromptInputError("标题格式不对");
  const name = value.trim();
  if (!name) return promptNameFromBody(body);
  if (name.length > PROMPT_NAME_MAX) throw new PromptInputError("标题太长了，最多 60 个字");
  return name;
}

/** 置顶在前，其次用得多，再用得新。 */
export function sortPrompts(list: readonly Prompt[]): Prompt[] {
  return list
    .slice()
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.uses - a.uses ||
        b.updatedAt - a.updatedAt ||
        a.id.localeCompare(b.id),
    );
}

export type PromptPatch = {
  name?: unknown;
  body?: unknown;
  pinned?: unknown;
};

/** 按 PATCH 语义合并：没给的字段保持原样，给了就校验后覆盖。 */
export function patchPrompt(prompt: Prompt, patch: PromptPatch, now: number): Prompt {
  const body = patch.body === undefined ? prompt.body : readPromptBody(patch.body);
  const name = patch.name === undefined ? prompt.name : cleanPromptName(patch.name, body);
  let pinned = prompt.pinned;
  if (patch.pinned !== undefined) {
    if (typeof patch.pinned !== "boolean") throw new PromptInputError("置顶状态格式不对");
    pinned = patch.pinned;
  }
  return { ...prompt, name, body, pinned, updatedAt: now };
}

/** 使用次数 +1，封顶防止一直用一直涨到离谱。 */
export function countPromptUse(prompt: Prompt, now: number): Prompt {
  return { ...prompt, uses: Math.min(prompt.uses + 1, PROMPT_USES_MAX), updatedAt: now };
}
