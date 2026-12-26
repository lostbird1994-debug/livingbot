import { i18n } from "@lingui/core";
import type { MessageBlock } from "@livingbot/contracts";
import { normalizeRunError } from "@livingbot/core";
import { translateRunError } from "./run-error";

/**
 * A localized, human summary for a stored kernel/task error.
 * Recognized model failures use the shared run-error wording; text already written for a person
 * (Chinese notices, local validation) passes through; any other raw English detail falls back to
 * a short localized message instead of leaking the kernel's original wording.
 */
export function readableError(raw: string | null | undefined, fallback = ""): string {
  const text = (raw ?? "").trim();
  if (!text) return fallback;
  const locale = i18n.locale;
  if (!locale) return /[\u3400-\u9fff]/.test(text) ? text : fallback || text;
  const normalized = normalizeRunError(text, translateRunError, locale);
  const generic = translateRunError("The model provider returned an error.");
  if (normalized.summary !== generic) return normalized.summary;
  if (/[\u3400-\u9fff]/.test(text)) return text;
  return i18n._({ id: "Something went wrong. Try again.", message: "Something went wrong. Try again." });
}

type WarehouseCopyId =
  | "This source couldn't be organized. Try again."
  | "Temporarily disconnected. It will retry automatically."
  | "Organizing didn't finish. Try again.";

const WAREHOUSE_ZH: Record<WarehouseCopyId, string> = {
  "This source couldn't be organized. Try again.": "这次没整理成，可以再试一次",
  "Temporarily disconnected. It will retry automatically.": "暂时没连上，稍后会自动再试",
  "Organizing didn't finish. Try again.": "整理没有完成，可以再试一次",
};

/** Explicit-id copy shared by warehouse surfaces that are not on the Lingui macro pipeline yet. */
export function warehouseCopy(id: WarehouseCopyId): string {
  if (!i18n.locale) return WAREHOUSE_ZH[id];
  return i18n._({ id, message: id });
}

const UNFINISHED_STATUS = /^([\s\S]*?)工作未完成。\s*\n*\s*([\s\S]*)$/;

/**
 * A failed turn is stored as "工作未完成。" followed by the engine's raw error (a preview may
 * put an earlier notice in front of it). Rewrite that line for people in the active UI
 * language, keeping the heading and replacing the error with its human summary.
 */
export function readableStatusText(text: string): string {
  const match = UNFINISHED_STATUS.exec(text.trim());
  if (!match) return text;
  const before = (match[1] ?? "").trim();
  const heading = i18n.locale
    ? i18n._({ id: "The task didn't finish.", message: "The task didn't finish." })
    : "工作未完成。";
  const head = before ? `${before} ${heading}` : heading;
  const detail = (match[2] ?? "").trim();
  return detail ? `${head}\n\n${readableError(detail, detail)}` : head;
}

/** Apply readableStatusText to stored text blocks without touching any other block. */
export function readableMessageBlocks(blocks: readonly MessageBlock[]): MessageBlock[] {
  let changed = false;
  const next = blocks.map((block) => {
    if (block.kind !== "text") return block;
    const text = readableStatusText(block.text);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? next : (blocks as MessageBlock[]);
}
