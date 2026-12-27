import { routineExecutionId } from "../../../packages/kernel-runtime/src/routines.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import { IDLE_REVIEW_LABEL, type IdleReview } from "../../../packages/workbench/src/idle-review.ts";
import type { Bot, Run, Task } from "../../../packages/workbench/src/contracts.ts";
import type { Routine, RoutineReceipt, Routines } from "../../../packages/workbench/src/routines.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import type {
  RoutineLastOutcome,
  RoutineOverviewEntry,
  RoutineOverviewSchedule,
  RunUsage,
} from "../../../packages/contracts/src/runs.ts";
import { describeRunActivity, type RunActivityMeta } from "./run-activity.ts";

const TERMINAL_TASK = new Set<Task["status"]>(["completed", "failed", "cancelled"]);

type IdleReviewStatus = ReturnType<IdleReview["status"]>;

function usageOf(meta: RunActivityMeta | undefined): RunUsage | null {
  if (!meta?.usage) return null;
  const { input, output, cacheRead, cacheWrite, reasoning, total, calls, toolCalls } = meta.usage;
  return { input, output, cacheRead, cacheWrite, reasoning, total, calls, toolCalls };
}

/** The latest receipt that actually attempted a run (a deferred idle-only admission is not one). */
function latestReceipt(receipts: RoutineReceipt[]): RoutineReceipt | undefined {
  const attempted = receipts.filter(
    (entry) =>
      !(entry.status === "skipped" && (entry.error ?? "").includes("admission deferred")),
  );
  return attempted.sort(
    (a, b) => (b.startedAt ?? b.timestamp) - (a.startedAt ?? a.timestamp),
  )[0];
}

function taskForRoutineReceipt(
  tasks: Task[],
  routine: Routine,
  receipt: RoutineReceipt | undefined,
): Task | undefined {
  if (!receipt) return undefined;
  return tasks.find(
    (task) =>
      task.routine?.id === routine.id &&
      task.routine.jobId === receipt.jobId &&
      task.botId === receipt.botId &&
      task.reportConversationId === routine.conversationId &&
      (task.routine.runId === receipt.runId ||
        (receipt.startedAt !== undefined &&
          task.routine.occurrenceId ===
            routineExecutionId(receipt.jobId, receipt.startedAt))) &&
      (receipt.sessionId === undefined || task.routine.sessionId === receipt.sessionId),
  );
}

function receiptOutcome(
  receipt: RoutineReceipt,
  meta: RunActivityMeta | undefined,
): RoutineLastOutcome {
  const completed = receipt.status === "ok" && receipt.completion !== "failed";
  const cancelled = receipt.status === "skipped";
  const outcome = completed ? "completed" : cancelled ? "cancelled" : "failed";
  const unconfirmed = receipt.completion === "unknown" || receipt.status === "unknown";
  const error =
    outcome === "failed"
      ? (receipt.error ?? (unconfirmed ? "未确认完成" : null))
      : cancelled
        ? (receipt.error ?? null)
        : null;
  return {
    outcome,
    at: receipt.timestamp,
    startedAt: receipt.startedAt ?? null,
    completedAt: unconfirmed ? null : receipt.timestamp,
    error,
    summary: meta?.summary ?? receipt.summary ?? null,
    usage: usageOf(meta),
  };
}

function scheduleOf(routine: Routine): RoutineOverviewSchedule {
  const schedule = routine.schedule;
  if (schedule.kind === "cron") return { kind: "cron", expr: schedule.expr, tz: schedule.tz };
  if (schedule.kind === "at") return { kind: "at", at: schedule.at };
  return { kind: "every", everyMs: schedule.everyMs };
}

function latestRun(store: WorkbenchStore, taskId: string): Run | undefined {
  return store
    .find<Run>("runs", "taskId", taskId)
    .sort((a, b) => a.createdAt - b.createdAt)
    .at(-1);
}

/**
 * One snapshot of every scheduled item the board lists: user routines, the product's built-in
 * routines for each Bot, and the super admin's idle review, each with its latest outcome.
 */
export function buildRoutineOverview(input: {
  store: WorkbenchStore;
  routines: Routines;
  idleReviewStatus: IdleReviewStatus;
  bots: Bot[];
  managedRoutineId?: string;
  kernelStateRoot?: string;
  cacheFile?: string;
}): RoutineOverviewEntry[] {
  const { store, routines, bots, idleReviewStatus } = input;
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const tasks = store.list<Task>("tasks", -1);
  const visible = routines.list().filter((routine) => {
    if (routine.state === "removed") return false;
    const bot = botById.get(routine.botId);
    return Boolean(bot && !bot.archivedAt && !bot.removedAt);
  });

  // Gather the tasks that answer each routine's latest receipt and the latest idle review,
  // so one kernel read serves every row's usage.
  const receiptByRoutine = new Map<string, RoutineReceipt | undefined>();
  const taskByRoutine = new Map<string, Task | undefined>();
  for (const routine of visible) {
    const receipt = latestReceipt(routines.receipts(routine.id));
    receiptByRoutine.set(routine.id, receipt);
    taskByRoutine.set(routine.id, taskForRoutineReceipt(tasks, routine, receipt));
  }
  const admin = bots.find(
    (bot) => bot.agentId === SUPER_ADMIN_AGENT_ID && !bot.archivedAt && !bot.removedAt,
  );
  const idleTasks = tasks
    .filter((task) => task.idleReview !== undefined)
    .sort((a, b) => b.createdAt - a.createdAt);
  const lastIdleTask = idleTasks.find((task) => TERMINAL_TASK.has(task.status));
  const activityTasks = new Map<string, Task>();
  for (const task of taskByRoutine.values()) if (task) activityTasks.set(task.id, task);
  if (lastIdleTask) activityTasks.set(lastIdleTask.id, lastIdleTask);
  const activityRuns = [...activityTasks.keys()]
    .map((taskId) => latestRun(store, taskId))
    .filter((run): run is Run => run !== undefined);
  const metaByRun = describeRunActivity({
    store,
    runs: activityRuns,
    tasks: [...activityTasks.values()],
    bots,
    kernelStateRoot: input.kernelStateRoot,
    cacheFile: input.cacheFile,
  });
  const metaOfTask = (task: Task | undefined): RunActivityMeta | undefined => {
    if (!task) return undefined;
    const run = activityRuns.find((entry) => entry.taskId === task.id);
    return run ? metaByRun[run.id] : undefined;
  };

  const entries: RoutineOverviewEntry[] = [];
  if (admin) {
    const outcome = lastIdleTask ? (() => {
      const meta = metaOfTask(lastIdleTask);
      const run = activityRuns.find((entry) => entry.taskId === lastIdleTask.id);
      const startedAt = meta?.startedAt ?? run?.createdAt ?? lastIdleTask.createdAt;
      const completedAt = meta?.completedAt ?? run?.endedAt ?? lastIdleTask.updatedAt;
      const outcome =
        lastIdleTask.status === "completed"
          ? "completed"
          : lastIdleTask.status === "cancelled"
            ? "cancelled"
            : "failed";
      const failed = outcome === "failed";
      return {
        outcome,
        at: completedAt,
        startedAt,
        completedAt,
        error: failed ? (lastIdleTask.error ?? "未确认完成") : null,
        summary: meta?.summary ?? null,
        usage: usageOf(meta),
      } satisfies RoutineLastOutcome;
    })() : null;
    entries.push({
      id: "idle-review",
      kind: "idle-review",
      botId: admin.id,
      botName: admin.name,
      name: IDLE_REVIEW_LABEL,
      source: "system",
      builtinKind: "idle-review",
      enabled: idleReviewStatus.enabled,
      running: idleReviewStatus.reviewing,
      toggleable: true,
      schedule: {
        kind: "idle",
        idleThresholdMinutes: idleReviewStatus.idleThresholdMinutes,
        minGapHours: idleReviewStatus.minGapHours,
      },
      nextRunAt: null,
      lastRunAt: idleReviewStatus.lastRunAt ?? null,
      last: outcome,
      disabledReason: null,
    });
  }
  for (const routine of visible) {
    const bot = botById.get(routine.botId)!;
    const receipt = receiptByRoutine.get(routine.id);
    const meta = metaOfTask(taskByRoutine.get(routine.id));
    entries.push({
      id: routine.id,
      kind: "routine",
      botId: routine.botId,
      botName: bot.name,
      name: routine.name,
      source: routine.builtinKind ? "system" : "user",
      builtinKind: routine.builtinKind ?? null,
      enabled: routine.enabled,
      running: routine.runningAt !== undefined,
      toggleable:
        routine.state === "ready" &&
        Boolean(routine.nativeId && routine.revision) &&
        routine.id !== input.managedRoutineId,
      schedule: scheduleOf(routine),
      nextRunAt: routine.nextRunAt ?? null,
      lastRunAt: routine.lastRunAt ?? null,
      last: receipt ? receiptOutcome(receipt, meta) : null,
      disabledReason: routine.disabledReason ?? null,
    });
  }
  entries.sort(
    (a, b) =>
      Number(b.running) - Number(a.running) ||
      Number(b.enabled) - Number(a.enabled) ||
      (a.nextRunAt ?? Number.POSITIVE_INFINITY) - (b.nextRunAt ?? Number.POSITIVE_INFINITY) ||
      a.botName.localeCompare(b.botName) ||
      a.name.localeCompare(b.name),
  );
  return entries;
}
