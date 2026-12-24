import type { RemoteCachedMessage } from "../../../../packages/workbench/src/contracts";

/**
 * Unread and @-mention helpers for member-side remote groups. Everything here is local to this
 * device: the host never receives read marks or mention flags.
 */

const EVERYONE = "所有人";

export function messageBody(message: RemoteCachedMessage): string {
  const texts = message.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text ?? "")
    .filter(Boolean);
  return texts.length ? texts.join("\n") : (message.text ?? "");
}

export function isOwnMessage(message: RemoteCachedMessage, selfMemberId: string | undefined): boolean {
  if (!selfMemberId) return false;
  return message.author?.kind !== "bot" && message.author?.memberId === selfMemberId;
}

export function isSystemMessage(message: RemoteCachedMessage): boolean {
  return message.role === "system" || message.author?.kind === "system";
}

/** Locally queued messages carry pending/outbox fields and a placeholder sequence number. */
export function isQueuedMessage(message: RemoteCachedMessage): boolean {
  return Boolean(message.pending || message.outboxStatus || message.outboxId);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mentionsName(text: string, name: string): boolean {
  if (!name) return false;
  return new RegExp(`@${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, "u").test(text);
}

/** True when the message @-mentions my whole display name or everyone in the group. */
export function mentionsMe(
  message: RemoteCachedMessage,
  displayName: string | undefined | null,
): boolean {
  if (isSystemMessage(message) || isQueuedMessage(message)) return false;
  const text = messageBody(message);
  if (!text.includes("@")) return false;
  if (mentionsName(text, EVERYONE)) return true;
  return mentionsName(text, (displayName ?? "").trim());
}

/** Received messages after the read mark that someone else wrote. */
export function unreadMessages(
  messages: readonly RemoteCachedMessage[],
  selfMemberId: string | undefined,
  lastReadSeq: number | undefined,
): RemoteCachedMessage[] {
  const floor = lastReadSeq ?? 0;
  return messages.filter(
    (message) =>
      !isQueuedMessage(message) &&
      !isSystemMessage(message) &&
      !isOwnMessage(message, selfMemberId) &&
      (message.seq ?? 0) > floor,
  );
}

export function unreadCount(
  messages: readonly RemoteCachedMessage[],
  selfMemberId: string | undefined,
  lastReadSeq: number | undefined,
): number {
  return unreadMessages(messages, selfMemberId, lastReadSeq).length;
}

export function hasUnreadMention(
  messages: readonly RemoteCachedMessage[],
  selfMemberId: string | undefined,
  lastReadSeq: number | undefined,
  displayName: string | undefined | null,
): boolean {
  return unreadMessages(messages, selfMemberId, lastReadSeq).some((message) =>
    mentionsMe(message, displayName),
  );
}

/** Sequence number of the first unread message, for the "new messages" divider. */
export function firstUnreadSeq(
  messages: readonly RemoteCachedMessage[],
  selfMemberId: string | undefined,
  lastReadSeq: number | undefined,
): number | null {
  let first: number | null = null;
  for (const message of unreadMessages(messages, selfMemberId, lastReadSeq)) {
    if (first === null || message.seq < first) first = message.seq;
  }
  return first;
}
