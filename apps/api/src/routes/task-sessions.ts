import { runContinueJob } from "@livingbot/adapter-kit";
import { validateBotModelChange } from "@livingbot/adapters";
import type { Actor, TaskSession } from "@livingbot/contracts";
import { isTerminal, MODEL_REQUIRED_SEND_ERROR, TERMINAL_RUN_STATUSES } from "@livingbot/core";
import type { BotTaskSession } from "@livingbot/db";
import {
  appendEventInTransaction,
  availableInSpace,
  createThreadMessageInTransaction,
  effectiveWaitReason,
  IsolationError,
  listActiveTaskWorkByThreads,
  listTaskWork,
  primaryActiveRun,
  TASK_SESSION_CONCURRENCY,
  TASK_WORK_ACTIVE,
  TASK_WORK_KIND,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  UNRESOLVED_RUN_WAIT,
} from "@livingbot/db";
import { ORPCError } from "@orpc/server";
import { buildSendPrompt, buildUserMessageBlocks, resolveSendAttachments } from "../artifacts.js";
import { withSerializableRetry } from "../serializable-retry.js";
import { resolveThreadTarget, stopThreadRuns } from "../thread-target.js";
import type { RouterContext } from "./context.js";
import { botsRunOwnModels, modelSetup } from "./shared.js";

/** A conversation is as busy as its most attention-needing work item. */
const WORK_RUN_STATUS: Record<string, string> = {
  starting: "running",
  running: "running",
  polling: "running",
  stopping: "stopping",
  unconfirmed: "unconfirmed",
};
function workRunStatus(status: string): string {
  return WORK_RUN_STATUS[status.replace(/^work_/, "")] ?? "running";
}
function mostUrgent(current: string | undefined, next: string): string {
  const rank = (status: string) => (status === "unconfirmed" ? 2 : status === "stopping" ? 1 : 0);
  return current && rank(current) >= rank(next) ? current : next;
}

export function taskSessionsRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  async function present(rows: BotTaskSession[]): Promise<TaskSession[]> {
    if (rows.length === 0) return [];
    const botId = rows[0]!.botId;
    const threadIds = rows.map((row) => row.threadId);
    const [runs, threads, workByThread] = await Promise.all([
      deps.prisma.run.findMany({
        where: { botId, threadId: { in: threadIds } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      deps.prisma.thread.findMany({
        where: { id: { in: threadIds } },
        select: { id: true, unread: true },
      }),
      listActiveTaskWorkByThreads(deps.prisma, {
        spaceId: rows[0]!.spaceId,
        userId: rows[0]!.userId,
        botId,
        threadIds,
      }),
    ]);
    const byThread = new Map<string, typeof runs>();
    for (const run of runs) {
      const list = byThread.get(run.threadId) ?? [];
      list.push(run);
      byThread.set(run.threadId, list);
    }
    return rows.map((row) => {
      const threadRuns = byThread.get(row.threadId) ?? [];
      const latest = threadRuns[0];
      const active = threadRuns.filter((run) => !isTerminal(run.status));
      const work = workByThread.get(row.threadId) ?? [];
      const live = primaryActiveRun(active);
      const thread = threads.find((item) => item.id === row.threadId);
      if (!thread) throw new Error("Task session thread is missing");
      return {
        id: row.id,
        botId: row.botId,
        threadId: row.threadId,
        mainThreadId: row.mainThreadId,
        title: row.title,
        modelProvider: row.modelProvider,
        modelId: row.modelId,
        thinkingLevel: row.thinkingLevel,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        archivedAt: row.archivedAt?.toISOString() ?? null,
        unread: thread.unread,
        latestRunId: latest?.id ?? null,
        status: live?.status ?? (work.length ? "running" : (latest?.status ?? "idle")),
        resourceWaitReason:
          live?.resourceWaitReason ??
          (work.some((item) => item.state === "unconfirmed")
            ? "unconfirmed"
            : work.length
              ? null
              : effectiveWaitReason(latest?.status ?? "", latest?.resourceWaitReason)),
      };
    });
  }
  async function dto(row: BotTaskSession): Promise<TaskSession> {
    return (await present([row]))[0]!;
  }
  async function owned(actor: Actor, input: { botId: string; taskSessionId: string }) {
    await resolveThreadTarget(deps.prisma, actor, input, { includeArchived: true });
    return deps.prisma.botTaskSession.findFirstOrThrow({
      where: {
        id: input.taskSessionId,
        botId: input.botId,
        userId: actor.userId,
        spaceId: actor.spaceId,
      },
    });
  }
  async function activeRuns(actor: Actor, botId: string) {
    await resolveThreadTarget(deps.prisma, actor, { botId }, { includeArchived: true });
    const threadScope = { OR: [{ botId }, { taskBotId: botId }] };
    const [runs, work] = await Promise.all([
      deps.prisma.run.findMany({
        where: {
          botId,
          spaceId: actor.spaceId,
          userId: actor.userId,
          thread: threadScope,
          OR: [
            { status: { notIn: [...TERMINAL_RUN_STATUSES] } },
            // Work a finished turn handed to the host keeps the run listed after its turn.
            { resourceWaitReason: "background_work" },
            ...UNRESOLVED_RUN_WAIT.OR,
          ],
        },
        include: {
          routine: { select: { name: true } },
          thread: { include: { taskSession: true } },
        },
      }),
      // The work row is what actually keeps a finished turn busy, so it decides on its own
      // which conversations are still working and can be stopped — even when no run-level
      // marker is left to say so.
      deps.prisma.externalEffect.findMany({
        where: {
          spaceId: actor.spaceId,
          kind: TASK_WORK_KIND,
          status: { in: TASK_WORK_ACTIVE },
          run: { spaceId: actor.spaceId, userId: actor.userId, thread: threadScope },
        },
        select: {
          runId: true,
          status: true,
          run: {
            select: {
              threadId: true,
              routine: { select: { name: true } },
              thread: { select: { taskSession: { select: { id: true, title: true } } } },
            },
          },
        },
      }),
    ]);
    const listed = new Map<
      string,
      { id: string; threadId: string; taskSessionId: string | null; title: string; status: string }
    >();
    // A run can own several work items; the one needing attention decides how it reads.
    const workState = new Map<string, string>();
    for (const item of work)
      workState.set(item.runId, mostUrgent(workState.get(item.runId), workRunStatus(item.status)));
    for (const run of runs) {
      const waiting = effectiveWaitReason(run.status, run.resourceWaitReason);
      // A live turn reports its own state; work it handed to the host decides once it ended.
      const base = waiting === "background_work" ? run.status : (waiting ?? run.status);
      const status = workState.get(run.id) ?? base;
      // A finished run with nothing left to wait on has no place in the active list.
      if (isTerminal(status)) continue;
      listed.set(run.id, {
        id: run.id,
        threadId: run.threadId,
        taskSessionId: run.thread.taskSession?.id ?? null,
        title: run.thread.taskSession?.title ?? run.routine?.name ?? "主聊天",
        status,
      });
    }
    for (const item of work) {
      if (listed.has(item.runId)) continue;
      listed.set(item.runId, {
        id: item.runId,
        threadId: item.run.threadId,
        taskSessionId: item.run.thread.taskSession?.id ?? null,
        title: item.run.thread.taskSession?.title ?? item.run.routine?.name ?? "主聊天",
        status: workState.get(item.runId) ?? "running",
      });
    }
    return [...listed.values()];
  }
  return {
    taskSessions: {
      activeRuns: authed.taskSessions.activeRuns.handler(async ({ context, input }) =>
        activeRuns(context.actor, input.botId),
      ),
      stopAll: authed.taskSessions.stopAll.handler(async ({ context, input }) => {
        const active = await activeRuns(context.actor, input.botId);
        const requested = new Set(input.runIds);
        const selected = active.filter((run) => requested.has(run.id));
        const byThread = new Map<string, typeof selected>();
        for (const run of selected)
          byThread.set(run.threadId, [...(byThread.get(run.threadId) ?? []), run]);
        let stopped = 0;
        for (const runs of byThread.values()) {
          const target = await resolveThreadTarget(
            deps.prisma,
            context.actor,
            {
              botId: input.botId,
              ...(runs[0]!.taskSessionId ? { taskSessionId: runs[0]!.taskSessionId! } : {}),
            },
            { includeArchived: true },
          );
          // Same ordering as threads.stop: the run ids are cancelled inside stopThreadRuns
          // (it calls cancelNativeRuns itself). Every run owns its own native session, so
          // there is no earlier turn that has to confirm termination first.
          const result = await stopThreadRuns(deps, context.actor, target, {
            runIds: runs.map((run) => run.id),
          });
          stopped += result.cancelledRunCount;
        }
        return { stopped };
      }),
      capabilities: authed.taskSessions.capabilities.handler(async () => ({
        enabled: (await deps.independentTasksAvailable?.()) ?? false,
        concurrency: TASK_SESSION_CONCURRENCY,
      })),
      list: authed.taskSessions.list.handler(async ({ context, input }) => {
        await resolveThreadTarget(deps.prisma, context.actor, input, { includeArchived: true });
        const actor = context.actor;
        const where = {
          botId: input.botId,
          spaceId: actor.spaceId,
          userId: actor.userId,
          ...(input.includeArchived ? {} : { archivedAt: null }),
        };
        const cursor = input.cursor
          ? await deps.prisma.botTaskSession.findFirst({
              where: { ...where, id: input.cursor },
              select: { updatedAt: true, id: true },
            })
          : null;
        if (input.cursor && !cursor) return [];
        const rows = await deps.prisma.botTaskSession.findMany({
          where: cursor
            ? {
                AND: [
                  where,
                  {
                    OR: [
                      { updatedAt: { lt: cursor.updatedAt } },
                      { updatedAt: cursor.updatedAt, id: { lt: cursor.id } },
                    ],
                  },
                ],
              }
            : where,
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
          ...(input.limit ? { take: input.limit } : {}),
        });
        return present(rows);
      }),
      start: authed.taskSessions.start.handler(async ({ context, input }) => {
        if (!(await deps.independentTasksAvailable?.()))
          throw new ORPCError("BAD_REQUEST", {
            message: "Independent tasks require a compatible runtime.",
          });
        const actor = context.actor;
        const target = await resolveThreadTarget(deps.prisma, actor, { botId: input.botId });
        if (target.kind !== "bot") throw new IsolationError();
        const setup = await modelSetup(deps, actor);
        if (setup.needsModel && !(await botsRunOwnModels(deps, actor, [input.botId])))
          throw new ORPCError("BAD_REQUEST", { message: MODEL_REQUIRED_SEND_ERROR });
        const requestedModel =
          input.modelProvider !== undefined ||
          input.modelId !== undefined ||
          input.thinkingLevel !== undefined;
        const modelProvider =
          input.modelProvider ??
          (target.bot.modelProvider && target.bot.modelId
            ? target.bot.modelProvider
            : setup.model?.provider) ??
          null;
        const modelId =
          input.modelId ??
          (target.bot.modelProvider && target.bot.modelId
            ? target.bot.modelId
            : setup.model?.modelId) ??
          null;
        if (requestedModel) {
          const validated = await validateBotModelChange(ctx.botModelValidation(actor), {
            userId: actor.userId,
            spaceId: actor.spaceId,
            provider: modelProvider,
            model: modelId,
            thinkingLevel: input.thinkingLevel,
            current: {
              provider: target.bot.modelProvider ?? setup.model?.provider ?? null,
              model: target.bot.modelId ?? setup.model?.modelId ?? null,
            },
          });
          if (!validated.ok) throw new ORPCError("BAD_REQUEST", { message: validated.error });
        }
        const committed = await withSerializableRetry(() =>
          deps.prisma.$transaction(async (tx) => {
            // One Bot lock orders retries, concurrent starts and the execution-slot claim.
            await tx.$queryRaw`SELECT id FROM bots WHERE id = ${input.botId} FOR UPDATE`;
            const bot = await tx.bot.findFirst({
              where: {
                id: input.botId,
                spaceId: actor.spaceId,
                userId: actor.userId,
                archivedAt: null,
              },
            });
            if (!bot) throw new IsolationError();
            const prior = await tx.botTaskSession.findUnique({
              where: { botId_clientNonce: { botId: bot.id, clientNonce: input.clientNonce } },
            });
            if (prior) {
              const run = await tx.run.findFirstOrThrow({
                where: { threadId: prior.threadId },
                orderBy: { createdAt: "asc" },
              });
              const message = await tx.message.findFirstOrThrow({
                where: { threadId: prior.threadId, clientNonce: input.clientNonce },
              });
              const previous = message.blocks as Array<{
                kind: string;
                text?: string;
                artifactId?: string;
              }>;
              const requestMatched =
                previous
                  .filter((block) => block.kind === "text")
                  .map((block) => block.text)
                  .join("\n") === (input.text?.trim() ?? "") &&
                JSON.stringify(
                  previous
                    .filter((block) => block.artifactId)
                    .map((block) => block.artifactId)
                    .sort(),
                ) === JSON.stringify([...(input.artifactIds ?? [])].sort());
              return { session: prior, run, seq: message.seq, eventSeq: null, requestMatched };
            }
            // Both ownership and attachment admission are checked inside the creation transaction.
            const { blocks, artifacts } = await resolveSendAttachments(
              { prisma: tx, maxAttachmentsPerMessage: deps.env.maxAttachmentsPerMessage },
              actor,
              bot.id,
              input.artifactIds,
            );
            const connectorScope = [...new Set(input.connectorScope ?? [])];
            if (connectorScope.length) {
              const installs = await tx.capabilityInstall.count({
                where: {
                  id: { in: connectorScope },
                  ...availableInSpace(actor),
                  kind: { in: ["mcp", "api", "graphql"] },
                },
              });
              if (installs !== connectorScope.length) throw new IsolationError();
            }
            const thread = await tx.thread.create({
              data: { spaceId: actor.spaceId, userId: actor.userId, taskBotId: bot.id },
            });
            const session = await tx.botTaskSession.create({
              data: {
                spaceId: actor.spaceId,
                userId: actor.userId,
                botId: bot.id,
                mainThreadId: target.threadId,
                threadId: thread.id,
                title: input.title ?? (input.text?.trim().slice(0, 40) || "新任务"),
                clientNonce: input.clientNonce,
                modelProvider,
                modelId,
                thinkingLevel:
                  input.thinkingLevel !== undefined ? input.thinkingLevel : bot.thinkingLevel,
              },
            });
            const messageBlocks = buildUserMessageBlocks(input.text, blocks);
            const message = await createThreadMessageInTransaction(tx, {
              threadId: thread.id,
              role: "user",
              blocks: messageBlocks,
              clientNonce: input.clientNonce,
            });
            const task = await tx.task.create({
              data: {
                spaceId: actor.spaceId,
                userId: actor.userId,
                botId: bot.id,
                threadId: thread.id,
                prompt: buildSendPrompt(input.text, artifacts),
                status: "queued",
              },
            });
            const run = await tx.run.create({
              data: {
                spaceId: actor.spaceId,
                userId: actor.userId,
                botId: bot.id,
                threadId: thread.id,
                taskId: task.id,
                status: "queued",
                trigger: "user",
                sourceMessageId: message.id,
                clientNonce: input.clientNonce,
                connectorScope,
                modelProvider: session.modelProvider,
                modelId: session.modelId,
                thinkingLevel: session.thinkingLevel,
                modelPinned: Boolean(session.modelProvider && session.modelId),
              },
            });
            await tx.message.update({ where: { id: message.id }, data: { runId: run.id } });
            const event = await appendEventInTransaction(tx, {
              spaceId: actor.spaceId,
              threadId: thread.id,
              botId: bot.id,
              runId: run.id,
              type: "thread.message.created",
              payload: {
                messageId: message.id,
                seq: message.seq,
                role: "user",
                blocks: messageBlocks,
                runIds: [run.id],
              },
            });
            return { session, run, seq: message.seq, eventSeq: event.seq, requestMatched: true };
          }, THREAD_LOCK_TRANSACTION_OPTIONS),
        );
        if (committed.eventSeq !== null)
          await deps.events.notify(committed.session.threadId, committed.eventSeq);
        await deps.jobs.enqueue(runContinueJob(committed.run.id));
        return {
          session: await dto(committed.session),
          taskId: committed.run.taskId,
          runId: committed.run.id,
          seq: committed.seq,
          requestMatched: committed.requestMatched,
        };
      }),
      delete: authed.taskSessions.delete.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
          includeArchived: true,
        });
        const removed = await dto(await owned(context.actor, input));
        await stopThreadRuns(deps, context.actor, target);
        // Deletion is permanent: the session goes, and its thread carries the messages,
        // events, tasks, runs and feedback away with it. Receipts hold the session and its
        // runs by a restricting key, so they leave first.
        await deps.prisma.$transaction(async (tx) => {
          await tx.taskSessionReceipt.deleteMany({ where: { taskSessionId: input.taskSessionId } });
          await tx.botTaskSession.delete({ where: { id: input.taskSessionId } });
          await tx.thread.delete({ where: { id: target.threadId } });
        });
        return removed;
      }),
      rename: authed.taskSessions.rename.handler(async ({ context, input }) => {
        await owned(context.actor, input);
        return dto(
          await deps.prisma.botTaskSession.update({
            where: { id: input.taskSessionId },
            data: { title: input.title },
          }),
        );
      }),
      archive: authed.taskSessions.archive.handler(async ({ context, input }) => {
        const row = await owned(context.actor, input);
        const active = await deps.prisma.run.count({
          where: {
            threadId: row.threadId,
            status: { notIn: [...TERMINAL_RUN_STATUSES] },
          },
        });
        const work = await listTaskWork(deps.prisma, row, { activeOnly: true });
        if (input.archived && (active || work.length))
          throw new ORPCError("BAD_REQUEST", {
            message: "Stop or finish this task before archiving it.",
          });
        return dto(
          await deps.prisma.botTaskSession.update({
            where: { id: row.id },
            data: { archivedAt: input.archived ? new Date() : null },
          }),
        );
      }),
    },
  };
}
