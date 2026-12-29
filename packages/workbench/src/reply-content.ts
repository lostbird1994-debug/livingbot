import type { Block } from "./contracts.ts";

/** OpenClaw auto-reply protocol: only the exact whole reply is a control token. */
export function isSilentReply(text: string): boolean {
  return text.trim().toUpperCase() === "NO_REPLY";
}

export function hasReplyContent(blocks: Block[], silent = false): boolean {
  return blocks.some((block) => block.kind === "text"
    ? !silent && Boolean(block.text.trim()) && !isSilentReply(block.text)
    : block.kind !== "reasoning" && block.kind !== "tool");
}

/**
 * The transcript hides an assistant message that is finalized without a reply, and a routine's
 * in-progress activity until it actually says something. The snapshot read and the live journal
 * feed both apply this rule, so a quiet routine never flashes through the chat.
 */
export function isQuietAssistantMessage(message: {
  role: string;
  blocks: Block[];
  final?: boolean;
  silent?: boolean;
  routine?: boolean;
}): boolean {
  if (message.role !== "assistant") return false;
  if (hasReplyContent(message.blocks, message.silent)) return false;
  return message.final === true || message.routine === true;
}
