/**
 * 提示词库的跨组件口令：不靠层层传 props，走窗口事件。
 * - `openPromptPalette()` 让挂在 Shell 上的提示词面板打开（可选直接进入新建/预填正文）。
 * - 面板选中后广播 `INSERT_PROMPT_EVENT`，输入框听到后把正文放进草稿。
 */

export const OPEN_PROMPT_PALETTE_EVENT = "livingbot:open-prompt-palette";
export const INSERT_PROMPT_EVENT = "livingbot:insert-prompt";

export type PromptPaletteOpenDetail = {
  /** browse：打开搜索面板；new：直接弹新建小窗；body：把这段文字存为提示词。 */
  mode?: "browse" | "new" | "paste";
  body?: string;
};

export type InsertPromptDetail = {
  text: string;
  /** ⌘⏎：填入后直接发送。 */
  direct?: boolean;
};

export function openPromptPalette(detail: PromptPaletteOpenDetail = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_PROMPT_PALETTE_EVENT, { detail }));
}

export function dispatchInsertPrompt(text: string, direct = false) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(INSERT_PROMPT_EVENT, { detail: { text, direct } satisfies InsertPromptDetail }),
  );
}

export function onInsertPrompt(handler: (detail: InsertPromptDetail) => void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<InsertPromptDetail>).detail;
    if (detail && typeof detail.text === "string") handler(detail);
  };
  window.addEventListener(INSERT_PROMPT_EVENT, listener);
  return () => window.removeEventListener(INSERT_PROMPT_EVENT, listener);
}
