import { isTerminal, TERMINAL_RUN_STATUSES } from "@livingbot/core";
import type { PrismaClient } from "./client.js";
import { UNRESOLVED_RUN_WAIT } from "./run-wait.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "./transaction-retry.js";

/** How many independent task sessions one Bot may run at once. Unset or invalid means 2. */
export function readTaskSessionConcurrency(raw = process.env.LIVINGBOT_TASK_CONCURRENCY): number {
  if (raw === undefined || raw.trim() === "") return 2;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 32) return 2;
  return parsed;
}

export const TASK_SESSION_CONCURRENCY = readTaskSessionConcurrency();

/** Reserve one of this Bot's independent task slots, across workers and restarts. */
export async function claimTaskSessionSlot(prisma: PrismaClient, runId: string, botId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bots WHERE id = ${botId} FOR UPDATE`;
    const current = await tx.run.findUniqueOrThrow({ where: { id: runId } });
    if (current.botId !== botId) return false;
    if (isTerminal(current.status)) return false;
    if (current.taskSlotHeld) return true;
    const held = await tx.run.count({
      where: {
        botId,
        taskSlotHeld: true,
        id: { not: runId },
        OR: [{ status: { notIn: [...TERMINAL_RUN_STATUSES] } }, ...UNRESOLVED_RUN_WAIT.OR],
      },
    });
    if (held >= 2) {
      await tx.run.updateMany({
        where: { id: runId, status: "queued" },
        data: { resourceWaitReason: "task_slot", wakeAt: new Date(Date.now() + 2000) },
      });
      return false;
    }
    await tx.run.update({
      where: { id: runId },
      data: { taskSlotHeld: true, resourceWaitReason: null },
    });
    return true;
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}
