import type { ThreadMessage } from "@livingbot/contracts";

/** One sitting's file edits land seconds to a couple of minutes apart; a new run starts later. */
const MERGE_GAP_MS = 5 * 60 * 1000;

function isFileChangeOnly(message: ThreadMessage): boolean {
  return (
    message.role === "bot" &&
    message.blocks.length > 0 &&
    message.blocks.every((block) => block.kind === "file_change")
  );
}

/**
 * A routine that edits many files one by one writes one message per file, which leaves the chat
 * with a stack of separate "已改好" cards for one sitting. Consecutive messages that only carry
 * file changes and arrive within a few minutes of each other fold into the first of the burst.
 * A message that also says something, or a file change separated from the last one by a long
 * pause, is left exactly as it is.
 */
export function mergeFileChangeRuns(messages: ThreadMessage[]): ThreadMessage[] {
  const result: ThreadMessage[] = [];
  let current: ThreadMessage | undefined;
  let currentAt = 0;
  let merged = false;
  for (const message of messages) {
    // A message stamped with its turn already belongs to that turn's fold; a legacy standalone
    // file-change message only folds with its own kind, never across a turn.
    if (message.turnSeq !== undefined) {
      if (current) result.push(current);
      current = undefined;
      result.push(message);
      continue;
    }
    if (!isFileChangeOnly(message)) {
      if (current) result.push(current);
      current = undefined;
      result.push(message);
      continue;
    }
    const at = Date.parse(message.createdAt);
    if (current && Number.isFinite(at) && Number.isFinite(currentAt) && at - currentAt <= MERGE_GAP_MS) {
      current = { ...current, blocks: [...current.blocks, ...message.blocks] };
      currentAt = at;
      merged = true;
      continue;
    }
    if (current) result.push(current);
    current = message;
    currentAt = at;
  }
  if (current) result.push(current);
  return merged ? result : messages;
}
