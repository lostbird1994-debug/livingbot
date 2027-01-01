import assert from "node:assert/strict";
import test from "node:test";
import type { Bot, Message, Run, Task } from "../../../packages/workbench/src/contracts.ts";
import { IDLE_REVIEW_LABEL, type IdleReview } from "../../../packages/workbench/src/idle-review.ts";
import type { Routine, RoutineReceipt, Routines } from "../../../packages/workbench/src/routines.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import { buildRoutineOverview } from "./task-routines.ts";

const NOW = 1_800_000_000_000;

function routine(id: string, botId: string, conversationId: string, overrides: Partial<Routine> = {}): Routine {
  return {
    id,
    botId,
    conversationId,
    name: `任务 ${id}`,
    message: "做事",
    schedule: { kind: "cron", expr: "0 9 * * *", tz: "Asia/Shanghai" },
    state: "ready",
    enabled: true,
    nativeId: `native-${id}`,
    revision: "rev-1",
    nextRunAt: NOW + 3600_000,
    lastRunAt: NOW - 3600_000,
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 86_400_000,
    ...overrides,
  };
}

function receipt(
  routineId: string,
  botId: string,
  conversationId: string,
  overrides: Partial<RoutineReceipt> = {},
): RoutineReceipt {
  return {
    id: `receipt-${routineId}`,
    routineId,
    botId,
    conversationId,
    occurrenceKey: `occ-${routineId}`,
    jobId: `job-${routineId}`,
    timestamp: NOW - 1000,
    startedAt: NOW - 60_000,
    status: "ok",
    completion: "succeeded",
    delivery: "delivered",
    sessionId: "session-1",
    ...overrides,
  };
}

function fakeRoutines(
  list: Routine[],
  receipts: Record<string, RoutineReceipt[]>,
): Routines {
  return {
    list: () => list,
    receipts: (id: string) => receipts[id] ?? [],
  } as unknown as Routines;
}

function status(overrides: Partial<ReturnType<IdleReview["status"]>> = {}) {
  return {
    enabled: true,
    reviewing: false,
    idleThresholdMinutes: 15,
    windowHours: 24,
    minGapHours: 1,
    ...overrides,
  };
}

function putTask(store: WorkbenchStore, task: Partial<Task> & { id: string }): Task {
  const full: Task = {
    botId: "",
    conversationId: "",
    reportConversationId: "",
    title: "任务",
    status: "completed",
    createdAt: NOW - 60_000,
    updatedAt: NOW - 30_000,
    ...task,
  };
  store.put("tasks", full);
  return full;
}

function putRun(store: WorkbenchStore, id: string, taskId: string): Run {
  const run: Run = {
    id,
    taskId,
    sessionKey: "agent:atlas:explicit:livingbot-test",
    generation: 1,
    state: "completed",
    lastSequence: 1,
    createdAt: NOW - 90_000,
    endedAt: NOW - 45_000,
  };
  store.put("runs", run);
  return run;
}

function say(store: WorkbenchStore, message: Omit<Message, "updatedAt" | "final">): void {
  store.put("messages", { ...message, final: true, updatedAt: message.createdAt });
}

test("overview merges user routines, built-in routines and the super admin idle review", () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const admin = store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
  const adminConversation = store.privateConversation(admin.id);

  const userRoutine = routine("user", bot.id, conversation.id);
  const builtin = routine("daily", bot.id, conversation.id, {
    name: "每日复盘",
    builtinKind: "daily-review",
    schedule: { kind: "cron", expr: "0 20 * * *", tz: "Asia/Shanghai" },
  });
  const managed = routine("managed", bot.id, conversation.id, { name: "审计" });
  const pending = routine("pending", bot.id, conversation.id, {
    name: "待绑定",
    state: "pending",
    nativeId: undefined,
    revision: undefined,
  });
  const removed = routine("removed", bot.id, conversation.id, { state: "removed" });

  // User routine: latest receipt matched a task and its reply becomes the summary.
  const userReceipt = receipt("managed", bot.id, conversation.id, { runId: "run-managed" });
  void userReceipt;
  const userRunTask = putTask(store, {
    id: "task-user",
    botId: bot.id,
    conversationId: conversation.id,
    reportConversationId: conversation.id,
    routine: {
      id: "user",
      jobId: "job-user",
      sessionId: "session-1",
      occurrenceId: "occ-user",
      runId: "run-user",
    },
  });
  putRun(store, "run-user", userRunTask.id);
  say(store, {
    id: "a-user",
    conversationId: conversation.id,
    botId: bot.id,
    role: "assistant",
    taskId: userRunTask.id,
    blocks: [{ id: "b-user", kind: "text", text: "今天都处理完了" }],
    createdAt: NOW - 40_000,
  });

  // Built-in routine: a deferred admission receipt is not a run; the earlier one is.
  const builtinReceipts = [
    receipt("daily", bot.id, conversation.id, {
      id: "r-old",
      jobId: "job-daily",
      status: "ok",
      completion: "succeeded",
      timestamp: NOW - 5000,
      startedAt: NOW - 50_000,
    }),
    receipt("daily", bot.id, conversation.id, {
      id: "r-deferred",
      jobId: "job-daily",
      status: "skipped",
      completion: undefined,
      error: "admission deferred: bot busy",
      timestamp: NOW - 100,
      startedAt: NOW - 100,
    }),
  ];

  // Idle review: latest terminal task is the failed one.
  putTask(store, {
    id: "task-review-old",
    botId: admin.id,
    conversationId: adminConversation.id,
    reportConversationId: adminConversation.id,
    title: IDLE_REVIEW_LABEL,
    status: "completed",
    idleReview: { reviewId: "old" },
    createdAt: NOW - 7200_000,
    updatedAt: NOW - 7100_000,
  });
  const reviewTask = putTask(store, {
    id: "task-review",
    botId: admin.id,
    conversationId: adminConversation.id,
    reportConversationId: adminConversation.id,
    title: IDLE_REVIEW_LABEL,
    status: "failed",
    error: "复盘没跑完",
    idleReview: { reviewId: "recent" },
    createdAt: NOW - 1000,
    updatedAt: NOW - 500,
  });
  putRun(store, "run-review", reviewTask.id);

  const entries = buildRoutineOverview({
    store,
    routines: fakeRoutines(
      [userRoutine, builtin, managed, pending, removed],
      {
        user: [receipt("user", bot.id, conversation.id, { runId: "run-user", timestamp: NOW - 1000 })],
        daily: builtinReceipts,
      },
    ),
    idleReviewStatus: status(),
    bots: [bot, admin],
    managedRoutineId: "managed",
  });

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  assert.equal(byId.has("removed"), false, "removed routines are hidden");

  const idle = byId.get("idle-review")!;
  assert.equal(idle.kind, "idle-review");
  assert.equal(idle.botId, admin.id);
  assert.equal(idle.name, IDLE_REVIEW_LABEL);
  assert.equal(idle.source, "system");
  assert.equal(idle.builtinKind, "idle-review");
  assert.equal(idle.toggleable, true);
  assert.deepEqual(idle.schedule, { kind: "idle", idleThresholdMinutes: 15, minGapHours: 1 });
  assert.equal(idle.last?.outcome, "failed");
  assert.equal(idle.last?.error, "复盘没跑完");
  assert.equal(idle.last?.startedAt, NOW - 90_000);
  assert.equal(idle.last?.completedAt, NOW - 45_000);
  assert.equal(idle.last?.at, NOW - 45_000);

  const user = byId.get("user")!;
  assert.equal(user.source, "user");
  assert.equal(user.builtinKind, null);
  assert.equal(user.toggleable, true);
  assert.equal(user.botName, "Atlas");
  assert.equal(user.last?.outcome, "completed");
  assert.equal(user.last?.summary, "今天都处理完了");
  assert.equal(user.last?.startedAt, NOW - 60_000);
  assert.equal(user.last?.completedAt, NOW - 1000);

  const daily = byId.get("daily")!;
  assert.equal(daily.source, "system");
  assert.equal(daily.builtinKind, "daily-review");
  assert.equal(daily.last?.outcome, "completed");
  assert.equal(daily.last?.at, NOW - 5000, "the deferred admission receipt is ignored");

  assert.equal(byId.get("managed")?.toggleable, false, "managed audit routine is not switchable");
  assert.equal(byId.get("pending")?.toggleable, false, "pending routine is not switchable");
  store.close();
});

test("failed, cancelled and deferred receipts keep their own outcomes", () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const failedRoutine = routine("failed", bot.id, conversation.id, { nextRunAt: NOW + 1000 });
  const cancelledRoutine = routine("cancelled", bot.id, conversation.id, { nextRunAt: NOW + 2000 });
  const unconfirmed = routine("unconfirmed", bot.id, conversation.id, { nextRunAt: NOW + 3000 });
  const entries = buildRoutineOverview({
    store,
    routines: fakeRoutines(
      [failedRoutine, cancelledRoutine, unconfirmed],
      {
        failed: [
          receipt("failed", bot.id, conversation.id, {
            status: "error",
            completion: "failed",
            error: "超时了",
          }),
        ],
        cancelled: [
          receipt("cancelled", bot.id, conversation.id, {
            status: "skipped",
            completion: undefined,
            error: "用户取消了",
          }),
        ],
        unconfirmed: [
          receipt("unconfirmed", bot.id, conversation.id, {
            status: "unknown",
            completion: "unknown",
          }),
        ],
      },
    ),
    idleReviewStatus: status(),
    bots: [bot],
  });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  assert.equal(byId.get("failed")?.last?.outcome, "failed");
  assert.equal(byId.get("failed")?.last?.error, "超时了");
  assert.equal(byId.get("cancelled")?.last?.outcome, "cancelled");
  assert.equal(byId.get("cancelled")?.last?.error, "用户取消了");
  assert.equal(byId.get("unconfirmed")?.last?.outcome, "failed");
  assert.equal(byId.get("unconfirmed")?.last?.error, "未确认完成");
  assert.equal(byId.get("unconfirmed")?.last?.completedAt, null);
  // All enabled and without running work: the earliest next run comes first.
  assert.deepEqual(entries.map((entry) => entry.id), ["failed", "cancelled", "unconfirmed"]);
  store.close();
});

test("running routines sort first and entries for archived bots are hidden", () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const archived = store.createBot({ name: "Old", agentId: "old" });
  const archivedConversation = store.privateConversation(archived.id);
  store.put<Bot>("bots", { ...archived, archivedAt: NOW });
  const idleRoutine = routine("idle", bot.id, conversation.id, {
    name: "停用的",
    enabled: false,
    nextRunAt: undefined,
  });
  const running = routine("running", bot.id, conversation.id, {
    name: "正在跑",
    runningAt: NOW - 1000,
    nextRunAt: NOW + 999_999,
  });
  const entries = buildRoutineOverview({
    store,
    routines: fakeRoutines(
      [idleRoutine, running, routine("gone", archived.id, archivedConversation.id)],
      {},
    ),
    idleReviewStatus: status(),
    bots: store.list<Bot>("bots", -1),
  });
  assert.deepEqual(entries.map((entry) => entry.id), ["running", "idle"]);
  assert.equal(entries[0]?.running, true);
  assert.equal(entries[1]?.running, false);
  assert.equal(entries[1]?.last, null);
  store.close();
});
