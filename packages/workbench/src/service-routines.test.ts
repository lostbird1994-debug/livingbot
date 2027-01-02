import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { mock } from "node:test";
import type { HistoryPage, RuntimeObservation } from "../../kernel-runtime/src/contracts.ts";
import type {
  NativeRoutine,
  RoutineOutcome,
  RoutineProvider,
} from "../../kernel-runtime/src/routines.ts";
import type { Message, Run, Task } from "./contracts.ts";
import {
  DAILY_REVIEW_CRON,
  DAILY_REVIEW_NAME,
  DAILY_REVIEW_PROMPT,
  dailyReviewGuidance,
  dailyReviewRoutineId,
  readDailyReviewCursor,
} from "./daily-review.ts";
import { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";

async function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const sessionKey = store.engineSessionKey(conversation.id, bot.id);
  let history: HistoryPage = {
    messages: [],
    sessionInfo: {
      key: sessionKey,
      sessionId: "physical-session",
      hasActiveRun: false,
      activeRunIds: [],
    },
  };
  class Kernel extends EventEmitter {
    generation = 1;
    phase = "ready";
    async request<T>(method: string): Promise<T> {
      return (method === "question.list" ? { questions: [] } : []) as T;
    }
    async recoverHistory() {
      return history;
    }
    async send(): Promise<never> {
      throw new Error("Recovery must not dispatch work");
    }
    async abort(): Promise<never> {
      throw new Error("Recovery must not abort work");
    }
  }
  const kernel = new Kernel();
  let native!: NativeRoutine;
  let entries: RoutineOutcome[] = [];
  let runNowCalls = 0;
  const provider: RoutineProvider = {
    async list(agentId) {
      return native?.agentId === agentId ? [native] : [];
    },
    async create(definition) {
      return (native = {
        ...definition,
        id: "job",
        revision: "one",
        enabled: true,
        runningAt: 123,
      });
    },
    async get() {
      return native;
    },
    async history() {
      return { entries, hasMore: false };
    },
    async setEnabled() {
      return native;
    },
    async update() {
      return native;
    },
    async remove() {},
    async runNow() {
      runNowCalls++;
      return { runId: "fresh-run" };
    },
  };
  const service = new WorkbenchService(store, kernel, undefined, undefined, undefined, provider);
  await service.routines!.create({
    id: "routine",
    botId: bot.id,
    conversationId: conversation.id,
    name: "Synthetic work",
    message: "Synthetic brief",
    schedule: { kind: "every", everyMs: 60_000 },
  });
  const task = (await service.adoptScheduledRun({
    trigger: "cron",
    jobId: "job",
    runId: "model-run",
    agentId: "atlas",
    sessionKey,
    sessionId: "physical-session",
  }))!;
  native = { ...native, runningAt: undefined };
  const receipt: RoutineOutcome = {
    jobId: "job",
    runId: "cron:job:123:cron-slot-v1.synthetic",
    occurrenceKey: "run:cron:job:123:cron-slot-v1.synthetic",
    startedAt: 123,
    timestamp: 456,
    status: "error",
    completion: "failed",
    summary: "Synthetic timeout",
    delivery: "not-requested",
    sessionKey,
    sessionId: "physical-session",
  };
  entries = [receipt];
  return {
    store,
    kernel,
    service,
    task,
    sessionKey,
    receipt,
    setReceipts(value: RoutineOutcome[]) {
      entries = value;
    },
    setHistory(value: HistoryPage) {
      history = value;
    },
    history: () => history,
    runNowCalls: () => runNowCalls,
    close() {
      service.detach();
      store.close();
    },
  };
}

test("kernel readiness discovers native schedules and installs the system routines", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const sessionKey = store.engineSessionKey(conversation.id, bot.id);
  class Kernel extends EventEmitter {
    generation = 1;
    phase = "ready";
    async request<T>(method: string): Promise<T> {
      return (method === "question.list" ? { questions: [] } : []) as T;
    }
    async recoverHistory(): Promise<HistoryPage> {
      return { messages: [] };
    }
    async send(): Promise<never> {
      throw new Error("Discovery must not dispatch work");
    }
    async abort(): Promise<never> {
      throw new Error("Discovery must not abort work");
    }
  }
  const kernel = new Kernel();
  const jobs: NativeRoutine[] = [
    {
      id: "bot-created",
      agentId: bot.agentId,
      sessionKey,
      name: "Native work",
      message: "Synthetic brief",
      schedule: { kind: "every", everyMs: 60_000 },
      revision: "one",
      enabled: true,
    },
  ];
  const unexpected = async (): Promise<never> => {
    throw new Error("Discovery must not change native jobs");
  };
  const provider: RoutineProvider = {
    async list(agentId) {
      return agentId === bot.agentId ? jobs : [];
    },
    async get(id) {
      return jobs.find((job) => job.id === id)!;
    },
    // Readiness owns the system schedules, so it may declare them once each.
    async create(definition) {
      const job: NativeRoutine = {
        ...definition,
        id: `declared-${jobs.length}`,
        revision: "one",
        enabled: true,
      };
      jobs.push(job);
      return job;
    },
    async history() {
      return { entries: [], hasMore: false };
    },
    setEnabled: unexpected,
    update: unexpected,
    remove: unexpected,
    runNow: unexpected,
  };
  const service = new WorkbenchService(store, kernel, undefined, undefined, undefined, provider);
  try {
    assert.equal(service.routines!.list().length, 0);
    kernel.emit("observation", { type: "ready", generation: 1 } as RuntimeObservation);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(service.routines!.get("native:bot-created").nativeId, "bot-created");
    const review = service.routines!.list().find((row) => row.builtinKind === "daily-review");
    assert.equal(review?.nativeId, "declared-1");
    assert.equal(review?.enabled, true);
    const health = service.routines!.list().find((row) => row.builtinKind === "bot-health");
    assert.equal(health?.nativeId, "declared-2");
    assert.equal(health?.enabled, true);
    assert.equal(store.list("tasks").length, 0);
    assert.equal(
      store.eventsAfter(0).filter((event) => event.type === "operation.failed").length,
      0,
    );
  } finally {
    service.detach();
    store.close();
  }
});

test("startup does not rewrite an existing built-in schedule", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const sessionKey = store.engineSessionKey(conversation.id, bot.id);
  class Kernel extends EventEmitter {
    generation = 1;
    phase = "ready";
    async request<T>(method: string): Promise<T> {
      return (method === "question.list" ? { questions: [] } : []) as T;
    }
    async recoverHistory(): Promise<HistoryPage> {
      return { messages: [] };
    }
    async send(): Promise<never> {
      throw new Error("Readiness must not dispatch work");
    }
    async abort(): Promise<never> {
      throw new Error("Readiness must not abort work");
    }
  }
  const jobs: NativeRoutine[] = [
    {
      id: "review-job",
      agentId: bot.agentId,
      sessionKey,
      name: DAILY_REVIEW_NAME,
      message: "旧版提示词",
      schedule: { kind: "cron", expr: DAILY_REVIEW_CRON, tz: "Asia/Shanghai" },
      revision: "one",
      enabled: true,
    },
  ];
  let refusals = 1;
  const provider: RoutineProvider = {
    async list(agentId) {
      return agentId === bot.agentId ? jobs : [];
    },
    async get(id) {
      return jobs.find((job) => job.id === id)!;
    },
    async create(definition) {
      const job: NativeRoutine = {
        ...definition,
        id: "review-job",
        revision: "two",
        enabled: true,
      };
      jobs.push(job);
      return job;
    },
    async update(id, revision, change) {
      // The first attempt lands while the kernel is still restarting its gateway.
      if (refusals-- > 0) throw new Error("cron.update unavailable during gateway restart");
      const job = {
        ...jobs.find((item) => item.id === id)!,
        message: change.message,
        revision: "two",
      };
      jobs.splice(0, jobs.length, job);
      return job;
    },
    async history() {
      return { entries: [], hasMore: false };
    },
    setEnabled: async () => {
      throw new Error("Readiness must not toggle native jobs");
    },
    remove: async () => {
      throw new Error("Readiness must not remove native jobs");
    },
    runNow: async () => ({ runId: null }),
  };
  store.put("routines", {
    id: dailyReviewRoutineId(bot.id),
    botId: bot.id,
    conversationId: conversation.id,
    name: DAILY_REVIEW_NAME,
    message: "旧版提示词",
    builtinKind: "daily-review",
    nativeId: "review-job",
    nativeOrigin: true,
    revision: "one",
    enabled: true,
    state: "ready",
    createdAt: 1,
    updatedAt: 1,
    schedule: { kind: "cron", expr: DAILY_REVIEW_CRON, tz: "Asia/Shanghai" },
  } as never);
  const kernel = new Kernel();
  const service = new WorkbenchService(store, kernel, undefined, undefined, undefined, provider);
  try {
    kernel.emit("observation", { type: "ready", generation: 1 } as RuntimeObservation);
    await new Promise<void>((resolve) => setTimeout(resolve, 2_500));
    const row = service.routines!.get(dailyReviewRoutineId(bot.id));
    assert.equal(row.message, "旧版提示词");
    assert.equal(jobs[0]!.message, "旧版提示词");
    assert.equal(row.executionConversationId, undefined);
    assert.equal(row.error, undefined);
  } finally {
    service.detach();
    store.close();
  }
});

test("retrying a routine's reply runs the routine again and keeps the earlier reply", async () => {
  const f = await fixture();
  try {
    const reply: Message = {
      id: "engine:routine-reply",
      conversationId: f.task.conversationId,
      botId: f.task.botId,
      role: "assistant",
      taskId: f.task.id,
      runId: "model-run",
      final: true,
      blocks: [{ id: "text", kind: "text", text: "Synthetic scheduled reply" }],
      routine: true,
      createdAt: 100,
      updatedAt: 100,
    };
    f.store.put("messages", reply);
    const result = await f.service.retryTurn({
      conversationId: f.task.conversationId,
      botId: f.task.botId,
      messageId: reply.id,
    });
    assert.equal(result.runId, "fresh-run");
    assert.equal(result.messageId, reply.id);
    assert.equal(f.runNowCalls(), 1);
    assert.equal(f.store.get<Message>("messages", reply.id)?.removedAt, undefined);
  } finally {
    f.close();
  }
});

test("cron refresh closes a lost error terminal with exact native end time and one failure notice", async () => {
  const f = await fixture();
  try {
    await f.service.routines!.refresh("routine");
    assert.equal(f.service.task(f.task.id).status, "failed");
    assert.equal(f.store.get<Run>("runs", "model-run")?.endedAt, 456);
    const reply = f.store.get<Message>("messages", "engine:model-run")!;
    assert.equal(reply.final, true);
    assert.deepEqual(reply.blocks, [
      { id: "status", kind: "text", text: "工作未完成。\n\nSynthetic timeout" },
    ]);
    assert.equal(f.store.snapshot().notifications.length, 1);
    await f.service.reconcile();
    await f.service.reconcile();
    assert.equal(f.store.snapshot().notifications.length, 1);
    assert.deepEqual(f.store.get<Message>("messages", reply.id)?.blocks, reply.blocks);
  } finally {
    f.close();
  }
});

test("missing, unknown and foreign cron receipts cannot end a task", async () => {
  for (const mismatch of ["none", "unknown", "job", "start", "session", "key", "occurrence"]) {
    const f = await fixture();
    try {
      f.setReceipts(
        mismatch === "none"
          ? []
          : [
              {
                ...f.receipt,
                ...(mismatch === "unknown" ? { completion: "unknown" as const } : {}),
                ...(mismatch === "job" ? { jobId: "other" } : {}),
                ...(mismatch === "start" ? { startedAt: 124 } : {}),
                ...(mismatch === "session" ? { sessionId: "other" } : {}),
                ...(mismatch === "key" ? { sessionKey: "other" } : {}),
                ...(mismatch === "occurrence" ? { occurrenceId: "cron:job:124" } : {}),
              },
            ],
      );
      await f.service.routines!.refresh("routine");
      assert.equal(f.service.task(f.task.id).status, "running", mismatch);
      assert.equal(f.store.get<Run>("runs", "model-run")?.endedAt, undefined);
    } finally {
      f.close();
    }
  }
});

test("active, queued, replaced and unobserved native runs remain untouched despite an outcome", async () => {
  for (const mode of ["active", "queued", "replaced", "unobserved"]) {
    const f = await fixture();
    try {
      f.setHistory({
        messages: [],
        sessionInfo: {
          key: f.sessionKey,
          sessionId: mode === "replaced" ? "other" : "physical-session",
          ...(mode === "active" ? { hasActiveRun: true, activeRunIds: ["model-run"] } : {}),
          ...(mode === "queued" ? { hasActiveRun: false } : {}),
        },
        ...(mode === "queued"
          ? { pendingInputs: { items: [{ id: "input", runId: "model-run", state: "queued" }] } }
          : {}),
      });
      await f.service.routines!.refresh("routine");
      assert.equal(f.service.task(f.task.id).status, "running", mode);
    } finally {
      f.close();
    }
  }
});

test("a different active run in the same session does not prevent closing the old occurrence", async () => {
  const f = await fixture();
  try {
    f.setHistory({
      ...f.history(),
      sessionInfo: {
        key: f.sessionKey,
        sessionId: "physical-session",
        hasActiveRun: true,
        activeRunIds: ["new-run"],
      },
    });
    const newer: Task = { ...f.task, id: "new-task", routine: undefined };
    f.store.put("tasks", newer);
    f.store.put<Run>("runs", {
      id: "new-run",
      taskId: newer.id,
      sessionKey: f.sessionKey,
      generation: 1,
      state: "running",
      lastSequence: 1,
      createdAt: 999,
    });
    await f.service.routines!.refresh("routine");
    assert.equal(f.service.task(f.task.id).status, "failed");
    assert.equal(f.service.task(newer.id).status, "running");
    assert.equal(f.store.get<Run>("runs", "new-run")?.state, "running");
  } finally {
    f.close();
  }
});

test("a succeeded receipt restores committed output before closing, without using its summary as a reply", async () => {
  for (const content of ["Committed output", "", "NO_REPLY"]) {
    const f = await fixture();
    try {
      f.setReceipts([
        { ...f.receipt, status: "ok", completion: "succeeded", summary: "Not a reply" },
      ]);
      f.setHistory({
        ...f.history(),
        messages: [
          {
            sessionId: "physical-session",
            messageId: "durable-result",
            message: {
              role: "assistant",
              api: "openclaw-transcript",
              provider: "openclaw",
              model: "automation-result",
              stopReason: "stop",
              content,
              openclawAutomation: { kind: "cron", jobId: "job", runId: "cron:job:123" },
            },
          },
        ],
      });
      await f.service.routines!.refresh("routine");
      assert.equal(f.service.task(f.task.id).status, "completed");
      assert.equal(f.store.get<Run>("runs", "model-run")?.endedAt, 456);
      const reply = f.store.get<Message>("messages", "engine:model-run")!;
      assert.deepEqual(
        reply.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])),
        [content],
      );
      assert.equal(reply.final, true);
      assert.equal(f.store.snapshot().notifications.length, content === "Committed output" ? 1 : 0);
    } finally {
      f.close();
    }
  }
});

test("late native terminals do not append or overwrite the settled cron result", async () => {
  const f = await fixture();
  try {
    await f.service.routines!.refresh("routine");
    const before = f.store.get<Message>("messages", "engine:model-run");
    const observation: RuntimeObservation = {
      type: "frame",
      generation: 1,
      frame: {
        event: "chat",
        payload: {
          runId: "model-run",
          sessionKey: f.sessionKey,
          state: "error",
          errorMessage: "Synthetic timeout",
        },
      },
    };
    f.kernel.emit("observation", observation);
    f.kernel.emit("observation", observation);
    assert.deepEqual(f.store.get<Message>("messages", "engine:model-run"), before);
    assert.equal(f.store.snapshot().notifications.length, 1);
  } finally {
    f.close();
  }
});

test("a scheduled daily review reads the messages after its cursor and advances it only once it completes", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  let sessionKey = store.engineSessionKey(conversation.id, bot.id);
  class Kernel extends EventEmitter {
    generation = 1;
    phase = "ready";
    async request<T>(method: string): Promise<T> {
      return (method === "question.list" ? { questions: [] } : []) as T;
    }
    async recoverHistory(): Promise<HistoryPage> {
      return { messages: [] };
    }
    async send(): Promise<never> {
      throw new Error("Reviews supply their own prompt");
    }
    async abort(): Promise<never> {
      throw new Error("Nothing to abort");
    }
  }
  const kernel = new Kernel();
  let native: NativeRoutine | undefined;
  const provider: RoutineProvider = {
    async list(agentId) {
      return native?.agentId === agentId ? [native] : [];
    },
    async create(definition) {
      sessionKey = definition.sessionKey;
      return (native = {
        ...definition,
        id: "review-job",
        revision: "one",
        enabled: true,
        runningAt: 123,
      });
    },
    async get() {
      return native!;
    },
    async history() {
      return { entries: [], hasMore: false };
    },
    async setEnabled() {
      return native!;
    },
    async update() {
      return native!;
    },
    async remove() {},
    async runNow() {
      return { runId: null };
    },
  };
  const service = new WorkbenchService(store, kernel, undefined, undefined, undefined, provider);
  const run = (runId: string, state: "final" | "error") =>
    kernel.emit("observation", {
      type: "frame",
      generation: 1,
      frame: {
        event: "chat",
        payload: {
          runId,
          sessionKey,
          state,
          errorMessage: "Synthetic failure",
          message: { role: "assistant", content: state === "final" ? "NO_REPLY" : "" },
        },
      },
    } as RuntimeObservation);
  try {
    const routine = await service.routines!.create({
      id: dailyReviewRoutineId(bot.id),
      botId: bot.id,
      conversationId: conversation.id,
      name: DAILY_REVIEW_NAME,
      message: DAILY_REVIEW_PROMPT,
      schedule: { kind: "cron", expr: DAILY_REVIEW_CRON, tz: "Asia/Shanghai" },
      builtinKind: "daily-review",
    });
    store.put<Message>("messages", {
      id: "user-1",
      conversationId: conversation.id,
      botId: bot.id,
      role: "user",
      blocks: [{ id: "text", kind: "text", text: "把本周的报销口径整理一下" }],
      final: true,
      createdAt: routine.createdAt + 1,
      updatedAt: routine.createdAt + 1,
    });
    const first = (await service.adoptScheduledRun({
      trigger: "cron",
      jobId: "review-job",
      runId: "model-run",
      agentId: "atlas",
      sessionKey,
      sessionId: "physical-session",
    }))!;
    assert.deepEqual(first.dailyReview?.messageIds, ["user-1"]);
    assert.match(dailyReviewGuidance(store, "model-run") ?? "", /把本周的报销口径整理一下/);
    assert.equal(readDailyReviewCursor(store, bot.id), null);

    // A failed review leaves the boundary alone so the next run reads the same messages.
    run("model-run", "error");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(service.task(first.id).status, "failed");
    assert.equal(readDailyReviewCursor(store, bot.id), null);

    native = { ...native!, runningAt: 456 };
    const second = (await service.adoptScheduledRun({
      trigger: "cron",
      jobId: "review-job",
      runId: "model-run-2",
      agentId: "atlas",
      sessionKey,
      sessionId: "physical-session",
    }))!;
    assert.deepEqual(second.dailyReview?.messageIds, ["user-1"]);
    run("model-run-2", "final");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(service.task(second.id).status, "completed");
    assert.deepEqual(readDailyReviewCursor(store, bot.id), {
      at: routine.createdAt + 1,
      id: "user-1",
    });
  } finally {
    service.detach();
    store.close();
  }
});

test("a rerun that finishes silently leaves a timed completion line in the transcript", async () => {
  const f = await fixture();
  try {
    const reply: Message = {
      id: "engine:routine-reply",
      conversationId: f.task.conversationId,
      botId: f.task.botId,
      role: "assistant",
      taskId: f.task.id,
      runId: "model-run",
      final: true,
      blocks: [{ id: "text", kind: "text", text: "⚠️ Tool Call failed" }],
      routine: true,
      createdAt: 100,
      updatedAt: 100,
    };
    f.store.put("messages", reply);
    f.setReceipts([
      {
        ...f.receipt,
        runId: "fresh-run",
        occurrenceKey: "run:fresh-run",
        status: "ok",
        completion: "succeeded",
        summary: "",
        error: undefined,
      },
    ]);
    mock.timers.enable({ apis: ["setTimeout"] });
    await f.service.retryTurn({
      conversationId: f.task.conversationId,
      botId: f.task.botId,
      messageId: reply.id,
    });
    mock.timers.tick(5000);
    for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    const notice = f.store.get<Message>("messages", "routine-rerun:job:run:fresh-run");
    assert.ok(notice);
    assert.equal(notice.role, "system");
    assert.equal(notice.routine, true);
    assert.match(
      notice.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
      /定时任务「Synthetic work」已于 \d{2}:\d{2} 重跑完成，这次没有需要说明的内容。/,
    );
    // The earlier failed reply stays in place and the completion line is readable in the transcript.
    assert.equal(f.store.get<Message>("messages", reply.id)?.removedAt, undefined);
    assert.ok(f.store.visibleMessages(f.task.conversationId).some((message) => message.id === notice.id));
  } finally {
    mock.timers.reset();
    f.close();
  }
});

test("a rerun that already delivered a reply does not add a completion line", async () => {
  const f = await fixture();
  try {
    const reply: Message = {
      id: "engine:routine-reply",
      conversationId: f.task.conversationId,
      botId: f.task.botId,
      role: "assistant",
      taskId: f.task.id,
      runId: "model-run",
      final: true,
      blocks: [{ id: "text", kind: "text", text: "⚠️ Tool Call failed" }],
      routine: true,
      createdAt: 100,
      updatedAt: 100,
    };
    f.store.put("messages", reply);
    f.store.put<Message>("messages", {
      id: "engine:fresh-run",
      conversationId: f.task.conversationId,
      botId: f.task.botId,
      role: "assistant",
      final: true,
      blocks: [{ id: "text", kind: "text", text: "这次整理完了" }],
      routine: true,
      createdAt: 200,
      updatedAt: 200,
    });
    f.setReceipts([
      {
        ...f.receipt,
        runId: "fresh-run",
        occurrenceKey: "run:fresh-run",
        status: "ok",
        completion: "succeeded",
        summary: "",
        error: undefined,
      },
    ]);
    mock.timers.enable({ apis: ["setTimeout"] });
    await f.service.retryTurn({
      conversationId: f.task.conversationId,
      botId: f.task.botId,
      messageId: reply.id,
    });
    mock.timers.tick(5000);
    for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(f.store.get<Message>("messages", "routine-rerun:job:run:fresh-run"), undefined);
    assert.ok(f.store.visibleMessages(f.task.conversationId).some((message) => message.id === "engine:fresh-run"));
  } finally {
    mock.timers.reset();
    f.close();
  }
});
