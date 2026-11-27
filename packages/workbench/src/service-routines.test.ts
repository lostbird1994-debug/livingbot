import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { HistoryPage, RuntimeObservation } from "../../kernel-runtime/src/contracts.ts";
import type { NativeRoutine, RoutineOutcome, RoutineProvider } from "../../kernel-runtime/src/routines.ts";
import type { Message, Run, Task } from "./contracts.ts";
import { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";

async function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const sessionKey = store.engineSessionKey(conversation.id, bot.id);
  let history: HistoryPage = {
    messages: [], sessionInfo: { key: sessionKey, sessionId: "physical-session", hasActiveRun: false, activeRunIds: [] },
  };
  class Kernel extends EventEmitter {
    generation = 1;
    phase = "ready";
    async request<T>(method: string): Promise<T> { return (method === "question.list" ? { questions: [] } : []) as T; }
    async recoverHistory() { return history; }
    async send(): Promise<never> { throw new Error("Recovery must not dispatch work"); }
    async abort(): Promise<never> { throw new Error("Recovery must not abort work"); }
  }
  const kernel = new Kernel();
  let native!: NativeRoutine;
  let entries: RoutineOutcome[] = [];
  const provider: RoutineProvider = {
    async list(agentId) { return native?.agentId === agentId ? [native] : []; },
    async create(definition) { return native = { ...definition, id: "job", revision: "one", enabled: true, runningAt: 123 }; },
    async get() { return native; },
    async history() { return { entries, hasMore: false }; },
    async setEnabled() { return native; },
    async update() { return native; },
    async remove() {},
    async runNow() { return { runId: null }; },
  };
  const service = new WorkbenchService(store, kernel, undefined, undefined, undefined, provider);
  await service.routines!.create({
    id: "routine", botId: bot.id, conversationId: conversation.id, name: "Synthetic work", message: "Synthetic brief",
    schedule: { kind: "every", everyMs: 60_000 },
  });
  const task = (await service.adoptScheduledRun({
    trigger: "cron", jobId: "job", runId: "model-run", agentId: "atlas", sessionKey, sessionId: "physical-session",
  }))!;
  native = { ...native, runningAt: undefined };
  const receipt: RoutineOutcome = {
    jobId: "job", runId: "cron:job:123:cron-slot-v1.synthetic",
    occurrenceKey: "run:cron:job:123:cron-slot-v1.synthetic",
    startedAt: 123, timestamp: 456, status: "error", completion: "failed",
    summary: "Synthetic timeout", delivery: "not-requested", sessionKey, sessionId: "physical-session",
  };
  entries = [receipt];
  return {
    store, kernel, service, task, sessionKey, receipt,
    setReceipts(value: RoutineOutcome[]) { entries = value; },
    setHistory(value: HistoryPage) { history = value; },
    history: () => history,
    close() { service.detach(); store.close(); },
  };
}

test("kernel readiness discovers native schedules even when the product has no routine rows", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const sessionKey = store.engineSessionKey(conversation.id, bot.id);
  class Kernel extends EventEmitter {
    generation = 1;
    phase = "ready";
    async request<T>(method: string): Promise<T> { return (method === "question.list" ? { questions: [] } : []) as T; }
    async recoverHistory(): Promise<HistoryPage> { return { messages: [] }; }
    async send(): Promise<never> { throw new Error("Discovery must not dispatch work"); }
    async abort(): Promise<never> { throw new Error("Discovery must not abort work"); }
  }
  const kernel = new Kernel();
  const native: NativeRoutine = {
    id: "bot-created", agentId: bot.agentId, sessionKey, name: "Native work", message: "Synthetic brief",
    schedule: { kind: "every", everyMs: 60_000 }, revision: "one", enabled: true,
  };
  const unexpected = async (): Promise<never> => { throw new Error("Discovery must not change native jobs"); };
  const provider: RoutineProvider = {
    async list(agentId) { return agentId === bot.agentId ? [native] : []; },
    async get() { return native; },
    async history() { return { entries: [], hasMore: false }; },
    create: unexpected, setEnabled: unexpected, update: unexpected, remove: unexpected, runNow: unexpected,
  };
  const service = new WorkbenchService(store, kernel, undefined, undefined, undefined, provider);
  try {
    assert.equal(service.routines!.list().length, 0);
    kernel.emit("observation", { type: "ready", generation: 1 } as RuntimeObservation);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(service.routines!.get("native:bot-created").nativeId, native.id);
    assert.equal(store.list("tasks").length, 0);
    assert.equal(store.eventsAfter(0).filter((event) => event.type === "operation.failed").length, 0);
  } finally { service.detach(); store.close(); }
});

test("cron refresh closes a lost error terminal with exact native end time and one failure notice", async () => {
  const f = await fixture();
  try {
    await f.service.routines!.refresh("routine");
    assert.equal(f.service.task(f.task.id).status, "failed");
    assert.equal(f.store.get<Run>("runs", "model-run")?.endedAt, 456);
    const reply = f.store.get<Message>("messages", "engine:model-run")!;
    assert.equal(reply.final, true);
    assert.deepEqual(reply.blocks, [{ id: "status", kind: "text", text: "工作未完成。\n\nSynthetic timeout" }]);
    assert.equal(f.store.snapshot().notifications.length, 1);
    await f.service.reconcile();
    await f.service.reconcile();
    assert.equal(f.store.snapshot().notifications.length, 1);
    assert.deepEqual(f.store.get<Message>("messages", reply.id)?.blocks, reply.blocks);
  } finally { f.close(); }
});

test("missing, unknown and foreign cron receipts cannot end a task", async () => {
  for (const mismatch of ["none", "unknown", "job", "start", "session", "key", "occurrence"]) {
    const f = await fixture();
    try {
      f.setReceipts(mismatch === "none" ? [] : [{
        ...f.receipt,
        ...(mismatch === "unknown" ? { completion: "unknown" as const } : {}),
        ...(mismatch === "job" ? { jobId: "other" } : {}),
        ...(mismatch === "start" ? { startedAt: 124 } : {}),
        ...(mismatch === "session" ? { sessionId: "other" } : {}),
        ...(mismatch === "key" ? { sessionKey: "other" } : {}),
        ...(mismatch === "occurrence" ? { occurrenceId: "cron:job:124" } : {}),
      }]);
      await f.service.routines!.refresh("routine");
      assert.equal(f.service.task(f.task.id).status, "running", mismatch);
      assert.equal(f.store.get<Run>("runs", "model-run")?.endedAt, undefined);
    } finally { f.close(); }
  }
});

test("active, queued, replaced and unobserved native runs remain untouched despite an outcome", async () => {
  for (const mode of ["active", "queued", "replaced", "unobserved"]) {
    const f = await fixture();
    try {
      f.setHistory({
        messages: [],
        sessionInfo: {
          key: f.sessionKey, sessionId: mode === "replaced" ? "other" : "physical-session",
          ...(mode === "active" ? { hasActiveRun: true, activeRunIds: ["model-run"] } : {}),
          ...(mode === "queued" ? { hasActiveRun: false } : {}),
        },
        ...(mode === "queued" ? { pendingInputs: { items: [{ id: "input", runId: "model-run", state: "queued" }] } } : {}),
      });
      await f.service.routines!.refresh("routine");
      assert.equal(f.service.task(f.task.id).status, "running", mode);
    } finally { f.close(); }
  }
});

test("a different active run in the same session does not prevent closing the old occurrence", async () => {
  const f = await fixture();
  try {
    f.setHistory({ ...f.history(), sessionInfo: {
      key: f.sessionKey, sessionId: "physical-session", hasActiveRun: true, activeRunIds: ["new-run"],
    } });
    const newer: Task = { ...f.task, id: "new-task", routine: undefined };
    f.store.put("tasks", newer);
    f.store.put<Run>("runs", {
      id: "new-run", taskId: newer.id, sessionKey: f.sessionKey, generation: 1, state: "running", lastSequence: 1, createdAt: 999,
    });
    await f.service.routines!.refresh("routine");
    assert.equal(f.service.task(f.task.id).status, "failed");
    assert.equal(f.service.task(newer.id).status, "running");
    assert.equal(f.store.get<Run>("runs", "new-run")?.state, "running");
  } finally { f.close(); }
});

test("a succeeded receipt restores committed output before closing, without using its summary as a reply", async () => {
  for (const content of ["Committed output", "", "NO_REPLY"]) {
    const f = await fixture();
    try {
      f.setReceipts([{ ...f.receipt, status: "ok", completion: "succeeded", summary: "Not a reply" }]);
      f.setHistory({ ...f.history(), messages: [{
        sessionId: "physical-session", messageId: "durable-result",
        message: {
          role: "assistant", api: "openclaw-transcript", provider: "openclaw", model: "automation-result",
          stopReason: "stop", content,
          openclawAutomation: { kind: "cron", jobId: "job", runId: "cron:job:123" },
        },
      }] });
      await f.service.routines!.refresh("routine");
      assert.equal(f.service.task(f.task.id).status, "completed");
      assert.equal(f.store.get<Run>("runs", "model-run")?.endedAt, 456);
      const reply = f.store.get<Message>("messages", "engine:model-run")!;
      assert.deepEqual(reply.blocks.flatMap((block) => block.kind === "text" ? [block.text] : []), [content]);
      assert.equal(reply.final, true);
      assert.equal(f.store.snapshot().notifications.length, content === "Committed output" ? 1 : 0);
    } finally { f.close(); }
  }
});

test("late native terminals do not append or overwrite the settled cron result", async () => {
  const f = await fixture();
  try {
    await f.service.routines!.refresh("routine");
    const before = f.store.get<Message>("messages", "engine:model-run");
    const observation: RuntimeObservation = { type: "frame", generation: 1, frame: {
      event: "chat", payload: { runId: "model-run", sessionKey: f.sessionKey, state: "error", errorMessage: "Synthetic timeout" },
    } };
    f.kernel.emit("observation", observation);
    f.kernel.emit("observation", observation);
    assert.deepEqual(f.store.get<Message>("messages", "engine:model-run"), before);
    assert.equal(f.store.snapshot().notifications.length, 1);
  } finally { f.close(); }
});
