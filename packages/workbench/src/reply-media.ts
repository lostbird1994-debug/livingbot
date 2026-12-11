import type { Block } from "./contracts.ts";
// This file imports nothing of its own; see apps/workbench-desktop/scripts/package.mjs.
import { localDocumentReferences } from "../../core/src/local-file-reference.ts";

/** Formats a Bot hands over by naming them, rather than with the delivery tool. */
const DELIVERABLE = /\.(?:png|jpe?g|gif|webp|heic|bmp|svg|pdf|xlsx?|docx?|pptx?|csv|txt|md|zip|json)$/i;

/**
 * The files the reply's final answer names inside its sentences, in the same places the reader
 * turns them into links. A path the reader can click is a hand-over whether or not the Bot meant
 * one, so each is carried like a pointer is. Mid-turn commentary is left alone: it names the files
 * a Bot is still reading, and a card for each would bury the answer.
 */
export function answerFileReferences(blocks: readonly Block[], finalMessageId: string | undefined): string[] {
  const streamed = blocks.filter((block) => block.kind === "text" && !block.native);
  const answer = new Set<string>();
  for (const block of blocks) {
    if (block.kind !== "text") continue;
    // The answer is its durable final record, or while that is still on its way, the closing text
    // the final frame wrote: its own block, or the streamed paragraph it completed in place.
    const isAnswer = block.native
      ? block.native.messageId === finalMessageId
      : (streamed.find((entry) => entry.id === "final") ?? streamed.at(-1))?.id === block.id;
    if (isAnswer) for (const reference of localDocumentReferences(block.text)) answer.add(reference.path);
  }
  return [...answer];
}

/**
 * The file a reply line is pointing at, when that line is nothing but the pointer.
 *
 * A Bot announces a picture the way the kernel it came from taught it — `MEDIA:<path>` — or
 * leaves a path alone on its line. The reader asked to see something; showing them the path
 * is not showing them anything. Only a line that *is* the reference qualifies: a path inside
 * a sentence is prose about a file, not a hand-over.
 */
export function mediaPathOf(line: string): string | undefined {
  const trimmed = line.trim().replace(/^`+|`+$/g, "").trim();
  if (!trimmed) return undefined;
  const named = /^(?:MEDIA:|file:\/\/)/i.test(trimmed);
  const path = named ? trimmed.replace(/^(?:MEDIA:\s*|file:\/\/)/i, "").trim() : trimmed;
  if (!DELIVERABLE.test(path)) return undefined;
  // Without the prefix, only a path that cannot be mistaken for prose counts as a hand-over.
  if (!named && !/^(?:~?\/|tasks\/|projects\/)/.test(path)) return undefined;
  return path;
}

/**
 * The hand-overs the kernel already split out of a reply. It turns `MEDIA:<path>` into its own
 * content item, so the text no longer mentions the file at all — the item is the reference, and
 * dropping it loses the picture even though the Bot asked for it to be shown.
 */
export function nativeMediaPaths(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (record.type !== "media") return [];
    const url = typeof record.url === "string" ? record.url : typeof record.path === "string" ? record.path : "";
    // A remote picture is fetched by the reader; only a file here is ours to hand over.
    const path = url.replace(/^file:\/\//i, "");
    return /^(?:~?\/|tasks\/|projects\/)/.test(path) ? [path] : [];
  });
}
