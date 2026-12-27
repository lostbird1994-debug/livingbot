import type { MessageBlock } from "@livingbot/contracts";

type Step = { label?: string; tool?: string };

function isPeerSendStep(step: Step): boolean {
  if (step.tool === "livingbot_message_bot") return true;
  // Older turns reached the tool through a generic dispatch wrapper whose label names it.
  return step.tool === "dispatch_action" && /livingbot message bot/i.test(step.label ?? "");
}

function isStepsBlock(
  block: MessageBlock,
): block is Extract<MessageBlock, { kind: "steps" }> {
  return block.kind === "steps";
}

/**
 * True when a Bot turn did nothing but send a letter to a peer: its tool calls are only the
 * peer send (and old dispatch wrapper) and it produced no files or questions. With a request
 * card on screen the whole turn adds nothing a reader needs.
 */
export function isPeerSendOnlyTurn(blocks: readonly MessageBlock[]): boolean {
  let sawPeerSend = false;
  for (const block of blocks) {
    if (block.kind === "text" || block.kind === "progress" || block.kind === "reasoning") continue;
    if (block.kind === "steps") {
      if (!block.steps.some((step: Step) => isPeerSendStep(step))) return false;
      if (!block.steps.every((step: Step) => isPeerSendStep(step))) return false;
      sawPeerSend = true;
      continue;
    }
    return false;
  }
  return sawPeerSend;
}

/**
 * The peer-send tool call already appears as its request card, and text written before the call
 * is only the Bot narrating the action it is about to take. Drop the tool row, the thinking and
 * the narration from the transcript; the text after (or last before) the call stays as the Bot's
 * reply to the owner. A message with no reply text at all is left alone so a failed call stays
 * visible instead of vanishing.
 */
export function foldPeerSendBlocks(blocks: readonly MessageBlock[]): MessageBlock[] {
  const sendsPeer = (block: MessageBlock) =>
    isStepsBlock(block) && block.steps.some((step: Step) => isPeerSendStep(step));
  const lastPeerCall = blocks.findLastIndex(sendsPeer);
  if (lastPeerCall === -1) return [...blocks];
  const isReplyText = (block: MessageBlock) =>
    block.kind === "text" && !block.preview && block.text.trim().length > 0;
  if (!blocks.some(isReplyText)) return [...blocks];
  const hasReplyAfter = blocks.slice(lastPeerCall + 1).some(isReplyText);
  const fallbackIndex = hasReplyAfter ? -1 : blocks.slice(0, lastPeerCall).findLastIndex(isReplyText);
  const output: MessageBlock[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.kind === "reasoning") continue;
    if (isStepsBlock(block)) {
      const steps = block.steps.filter((step: Step) => !isPeerSendStep(step));
      if (steps.length === 0) continue;
      output.push({ ...block, steps });
      continue;
    }
    if (block.kind === "text" && !block.preview && index < lastPeerCall && index !== fallbackIndex) {
      continue;
    }
    output.push(block);
  }
  return output;
}
