import type { Actor, MessageFeedbackInput } from "@livingbot/contracts";
import type { PrismaClient } from "@livingbot/db";
import { IsolationError } from "@livingbot/db";
import type { ThreadTarget } from "./thread-target.js";

/**
 * Record one reader's verdict on one bot reply.
 *
 * This is deliberately not a reaction: nothing is appended to the transcript and no run
 * starts, so a thumbs-down cannot wake the bot or bill a turn. The row is audit evidence —
 * a later review reads down votes, groups them by reason, and asks a model what went wrong.
 *
 * Upsert, keyed by (message, user): changing your mind replaces the verdict instead of
 * stacking several. An up vote drops the reasons a previous down vote carried, so a row
 * always describes the verdict it currently holds. A `null` sentiment withdraws the row.
 *
 * Returns false when the target is not a bot reply the bot actually wrote.
 */
export async function setMessageFeedback(
  deps: { prisma: PrismaClient },
  actor: Actor,
  target: Pick<ThreadTarget, "threadId">,
  input: MessageFeedbackInput,
): Promise<boolean> {
  const message = await deps.prisma.message.findFirst({
    where: { id: input.messageId, threadId: target.threadId },
    select: { id: true, role: true, botId: true },
  });
  if (!message) throw new IsolationError();
  if (message.role !== "bot" || !message.botId) return false;

  if (input.sentiment === null) {
    await deps.prisma.messageFeedback.deleteMany({
      where: { messageId: message.id, userId: actor.userId },
    });
    return true;
  }

  const down = input.sentiment === "down";
  const reasons = down ? [...new Set(input.reasons)] : [];
  const note = down ? input.note?.trim() || null : null;
  const verdict = { sentiment: input.sentiment, reasons, note };

  await deps.prisma.messageFeedback.upsert({
    where: { messageId_userId: { messageId: message.id, userId: actor.userId } },
    create: {
      spaceId: actor.spaceId,
      threadId: target.threadId,
      messageId: message.id,
      botId: message.botId,
      userId: actor.userId,
      ...verdict,
    },
    update: verdict,
  });
  return true;
}
