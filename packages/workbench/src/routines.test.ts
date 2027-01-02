import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { RoutineDefinition, RoutineEdit, NativeRoutine, RoutineOutcome, RoutineProvider } from "../../kernel-runtime/src/routines.ts";
import { WorkbenchStore } from "./store.ts";
import { Routines } from "./routines.ts";
import { DAILY_REVIEW_CRON, DAILY_REVIEW_NAME, DAILY_REVIEW_PROMPT, dailyReviewRoutineId } from "./daily-review.ts";
import {
  MEMORY_ORGANIZATION_PROMPT,
  memoryOrganizationRoutineId,
  WORKSPACE_ORGANIZATION_PROMPT,
  workspaceOrganizationRoutineId,
} from "./daily-maintenance.ts";
import type { NativeScheduledRun } from "./routines.ts";
import type { Run, Task } from "./contracts.ts";
import { nativeTask } from "./authority.ts";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";

function fixture(path = ":memory:") {
  const store = new WorkbenchStore(path);
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  let native: NativeRoutine;
  let creates = 0;
  let changes = 0;
  let loseCreation = false;
  const provider: RoutineProvider = {
    async list(agentId) { return native?.agentId === agentId ? [native] : []; },
    async create(definition: RoutineDefinition) {
      creates++;
      native ??= { ...definition, id: "native-job", revision: "rev-one", enabled: true };
      if (loseCreation) { loseCreation = false; throw new Error("Synthetic lost acknowledgment"); }
      return native;
    },
    async get() { return native; },
    async setEnabled(_id, revision, enabled) {
      assert.equal(revision, native.revision);
      changes++;
      native = { ...native, revision: `rev-${changes + 1}`, enabled }; return native;
    },
    async update(_id, revision, changes) {
      assert.equal(revision, native.revision);
      return native = { ...native, ...changes, revision: "edited-revision" };
    },
    async remove() {},
    async runNow() { return { runId: null }; },
    async history() {
      return { entries: [{
        occurrenceKey: "run:once", runId: "once", jobId: "native-job", status: "ok", completion: "unknown", delivery: "unknown", timestamp: 1,
      } as RoutineOutcome], hasMore: false };
    },
  };
  const routines = new Routines(store, provider);
  const input = {
    id: "create-one", botId: bot.id, conversationId: conversation.id,
    name: "Daily summary", message: "Synthetic task", schedule: { kind: "every" as const, everyMs: 86_400_000 },
  };
  return {
    store, provider, routines, input, counts: () => ({ creates, changes }),
    loseCreation() { loseCreation = true; }, native: () => native,
    changeNative(value: Partial<NativeRoutine>) { native = { ...native, ...value }; },
  };
}

test("kernel-created schedules appear once and panel changes target the original native job", async () => {
  const f = fixture();
  try {
    const sessionKey = f.store.engineSessionKey(f.input.conversationId, f.input.botId);
    f.changeNative({
      id: "bot-created", agentId: "atlas", sessionKey, name: "Native weekly work",
      message: "Synthetic native instructions", schedule: { kind: "cron", expr: "0 11 * * 5", tz: "Asia/Shanghai" },
      enabled: false, revision: "native-r1",
    });
    await f.routines.discover();
    const imported = f.routines.get("native:bot-created");
    assert.equal(imported.botId, f.input.botId);
    assert.equal(imported.conversationId, f.input.conversationId);
    assert.equal(imported.enabled, false);
    assert.equal(imported.nativeOrigin, true);
    assert.equal(f.counts().creates, 0);
    const cursor = f.store.cursor();
    await f.routines.discover();
    assert.equal(f.store.cursor(), cursor, "Inventory reads must not generate an event refresh loop");
    await f.routines.setEnabled(imported.id, true, imported.revision!);
    assert.equal(f.native().id, "bot-created");
    await f.routines.update(imported.id, f.routines.get(imported.id).revision!, {
      name: "Edited", message: "Edited instructions", schedule: imported.schedule,
    });
    assert.equal(f.native().id, "bot-created");
    assert.equal(f.native().message, "Edited instructions");
    assert.equal(f.counts().creates, 0);
    f.provider.list = async () => [];
    await f.routines.reconcile();
    assert.equal(f.routines.get(imported.id).state, "removed");
    assert.equal(f.counts().creates, 0, "Removal in the kernel must not recreate a job");
  } finally { f.routines.detach(); f.store.close(); }
});

test("discovery retains existing IDs, ignores foreign destinations and leaves removed jobs removed", async () => {
  const f = fixture();
  try {
    await f.routines.create(f.input);
    await f.routines.discover();
    assert.equal(f.routines.list().length, 1);
    assert.equal(f.routines.list()[0].id, f.input.id);
    f.changeNative({ sessionKey: "agent:atlas:foreign" });
    await f.routines.discover();
    assert.equal(f.routines.list().length, 1);
    await assert.rejects(f.routines.refresh(f.input.id), /ownership changed/);
    f.changeNative({ sessionKey: f.store.engineSessionKey(f.input.conversationId, f.input.botId) });
    await f.routines.remove(f.input.id, f.routines.get(f.input.id).revision!);
    await f.routines.reconcile();
    assert.equal(f.routines.get(f.input.id).state, "removed");
    assert.equal(f.counts().creates, 1);
  } finally { f.routines.detach(); f.store.close(); }
});

test("discovery reads the routine inventory a bounded number of times for many native jobs", async () => {
  const f = fixture();
  try {
    const jobs = Array.from({ length: 40 }, (_, index) => ({
      id: `native-${index}`, agentId: "atlas",
      sessionKey: f.store.engineSessionKey(f.input.conversationId, f.input.botId),
      name: `Synthetic schedule ${index}`, message: "Synthetic instructions",
      schedule: f.input.schedule, enabled: true, revision: "revision-one",
    }));
    f.provider.list = async () => jobs;
    const original = f.store.list.bind(f.store);
    let reads = 0;
    f.store.list = ((kind: string, limit?: number) => {
      if (kind === "routines") reads++;
      return original(kind, limit);
    }) as typeof f.store.list;
    await f.routines.discover();
    assert.equal(reads, 2, "Native job count must not multiply database inventory reads");
    assert.equal(f.routines.list().length, jobs.length);
    const cursor = f.store.cursor();
    reads = 0;
    await f.routines.discover();
    assert.equal(reads, 2);
    assert.equal(f.store.cursor(), cursor, "Unchanged discovery must remain read-only");
    jobs[0]!.enabled = false;
    jobs[0]!.revision = "revision-two";
    jobs.pop();
    await f.routines.discover();
    assert.equal(f.routines.get("native:native-0").enabled, false);
    assert.equal(f.routines.get("native:native-39").state, "removed");
  } finally { f.routines.detach(); f.store.close(); }
});

test("an older inventory cannot overwrite an edit or remove a newly installed schedule", async () => {
  const f = fixture();
  try {
    let release!: () => void;
    let entered!: () => void;
    const original = f.provider.list;
    const hold = () => {
      const held = new Promise<void>((done) => { release = done; });
      const reading = new Promise<void>((done) => { entered = done; });
      f.provider.list = async (...args) => {
        const snapshot = await original(...args);
        entered(); await held; return snapshot;
      };
      return reading;
    };
    let reading = hold();
    let discovery = f.routines.discover();
    await reading;
    const created = await f.routines.create(f.input);
    release(); await discovery;
    assert.equal(f.routines.get(created.id).state, "ready");
    reading = hold();
    discovery = f.routines.discover();
    await reading;
    await f.routines.update(created.id, created.revision!, {
      name: "Confirmed edit", message: "Updated task", schedule: f.input.schedule,
    });
    release(); await discovery;
    assert.equal(f.routines.get(created.id).name, "Confirmed edit");
    assert.equal(f.routines.get(created.id).revision, "edited-revision");
  } finally { f.routines.detach(); f.store.close(); }
});

test("native add and remove events synchronize the panel without creating another schedule", async () => {
  const f = fixture();
  try {
    f.changeNative({
      id: "bot-created", agentId: "atlas",
      sessionKey: f.store.engineSessionKey(f.input.conversationId, f.input.botId),
      name: "Native work", message: "Synthetic instructions", schedule: f.input.schedule,
      enabled: true, revision: "native-r1",
    });
    f.routines.observe({ type: "frame", generation: 1, frame: {
      event: "cron", payload: { jobId: "bot-created", action: "added" },
    } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(f.routines.get("native:bot-created").state, "ready");
    f.provider.list = async () => [];
    f.routines.observe({ type: "frame", generation: 1, frame: {
      event: "cron", payload: { jobId: "bot-created", action: "removed" },
    } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(f.routines.get("native:bot-created").state, "removed");
    await f.routines.refresh("native:bot-created");
    assert.equal(f.routines.get("native:bot-created").state, "removed");
    assert.equal(f.counts().creates, 0);
  } finally { f.routines.detach(); f.store.close(); }
});

test("an in-flight native refresh cannot revive a schedule removed from the panel", async () => {
  const f = fixture();
  try {
    const routine = await f.routines.create(f.input);
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    const reading = new Promise<void>((done) => { entered = done; });
    f.provider.get = async () => {
      const snapshot = f.native();
      entered(); await held; return snapshot;
    };
    const refreshing = f.routines.refresh(routine.id);
    await reading;
    await f.routines.remove(routine.id, routine.revision!);
    release(); await refreshing;
    assert.equal(f.routines.get(routine.id).state, "removed");
    assert.equal(f.routines.get(routine.id).enabled, false);
  } finally { f.routines.detach(); f.store.close(); }
});

test("a previously unknown native run is bound after discovering its original job", async () => {
  const f = fixture();
  try {
    const sessionKey = f.store.engineSessionKey(f.input.conversationId, f.input.botId);
    f.changeNative({
      id: "bot-created", agentId: "atlas", sessionKey, name: "Native work",
      message: "Synthetic", schedule: f.input.schedule, enabled: true, revision: "r1", runningAt: 123,
    });
    const task = await f.routines.adoptRun({
      trigger: "cron", jobId: "bot-created", runId: "model-native-run", sessionId: "physical",
      agentId: "atlas", sessionKey,
    }, 1, () => {});
    assert.equal(task?.routine?.id, "native:bot-created");
    assert.equal(task?.routine?.occurrenceId, "cron:bot-created:123");
    assert.equal(f.counts().creates, 0);
  } finally { f.routines.detach(); f.store.close(); }
});
test("pending schedules retain their request through uncertain creation and recovery without another visible task", async () => {
  const f = fixture();
  f.loseCreation();
  await assert.rejects(f.routines.create(f.input), /lost acknowledgment/);
  assert.equal(f.routines.get(f.input.id).state, "pending");
  await f.routines.reconcile();
  assert.equal(f.routines.get(f.input.id).nativeId, "native-job");
  assert.equal(f.routines.get(f.input.id).state, "ready");
  assert.equal(f.store.list("tasks").length, 0);
  await f.routines.create(f.input);
  assert.equal(f.counts().creates, 2);
  await assert.rejects(async () => f.routines.create({ ...f.input, message: "Conflicting input" }), /conflicts/);
  f.routines.detach(); f.store.close();
});
test("native disable is revision-bound, uncertain repeats are read-only and foreign jobs cannot replace an owned schedule", async () => {
  const f = fixture();
  const created = await f.routines.create(f.input);
  const disabled = await f.routines.setEnabled(created.id, false, created.revision!);
  assert.equal(disabled.enabled, false);
  await f.routines.setEnabled(created.id, false, disabled.revision!);
  assert.equal(f.counts().changes, 1);
  await assert.rejects(f.routines.setEnabled(created.id, true, created.revision!), /Refresh/);
  f.changeNative({ sessionKey: "agent:other:private" });
  await assert.rejects(f.routines.refresh(created.id), /ownership changed/);
  assert.equal(f.routines.get(created.id).enabled, false);
  f.routines.detach(); f.store.close();
});
test("native events update one occurrence receipt, preserve uncertain delivery and do not dispatch model turns", async () => {
  const f = fixture();
  await f.routines.create(f.input);
  await f.routines.refresh(f.input.id);
  await f.routines.refresh(f.input.id);
  const receipts = f.routines.receipts(f.input.id);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].delivery, "unknown");
  assert.equal(receipts[0].completion, "unknown");
  let repeatedReceipts = 0;
  f.store.on("event", (event: { type: string }) => {
    if (event.type === "routineReceipts.changed") repeatedReceipts++;
  });
  f.routines.observe({ type: "frame", generation: 1, frame: { event: "cron", payload: { jobId: "native-job", action: "finished" } } });
  // Join the event-triggered read before detaching the database.
  await f.routines.refresh(f.input.id);
  assert.equal(f.routines.receipts(f.input.id).length, 1);
  assert.equal(repeatedReceipts, 0, "An unchanged native receipt does not grow the journal");
  assert.deepEqual(f.counts(), { creates: 1, changes: 0 });
  f.routines.detach(); f.store.close();
});

test("waiting for an idle Bot is not recorded as a schedule result", async () => {
  const f = fixture();
  try {
    await f.routines.create(f.input);
    f.provider.history = async () => ({
      entries: [
        {
          occurrenceKey: "time:9", jobId: "native-job", status: "skipped", error: "cron: admission deferred",
          delivery: "not-requested", timestamp: 9,
        },
        {
          occurrenceKey: "run:done", runId: "done", jobId: "native-job", status: "ok", completion: "succeeded",
          delivery: "unknown", timestamp: 10,
        },
      ],
      hasMore: false,
    });
    await f.routines.refresh(f.input.id);
    assert.deepEqual(f.routines.receipts(f.input.id).map((item) => item.runId), ["done"]);
  } finally { f.routines.detach(); f.store.close(); }
});

test("a finish event during an older history read gets another pass without a polling timer", async () => {
  const f = fixture();
  await f.routines.create(f.input);
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  let reads = 0;
  const original = f.provider.history;
  f.provider.history = async (...args) => {
    reads++;
    if (reads === 1) { await held; return { entries: [], hasMore: false }; }
    return original(...args);
  };
  const reading = f.routines.refresh(f.input.id);
  // Wait until the first history request has actually begun.
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(reads, 1);
  f.routines.observe({ type: "frame", generation: 1, frame: { event: "cron", payload: { jobId: "native-job", action: "finished" } } });
  release();
  await reading;
  assert.equal(reads, 2);
  assert.equal(f.routines.receipts(f.input.id).length, 1);
  f.routines.detach(); f.store.close();
});

test("closing the product prevents a late native history response from touching its closed database", async () => {
  const f = fixture();
  await f.routines.create(f.input);
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  const original = f.provider.history;
  f.provider.history = async (...args) => { await held; return original(...args); };
  const reading = f.routines.refresh(f.input.id);
  await new Promise<void>((done) => setImmediate(done));
  f.routines.detach(); f.store.close();
  release();
  await reading;
});

test("an uncertain native disable recovers by reading and never submits a second mutation", async () => {
  const f = fixture();
  const created = await f.routines.create(f.input);
  const original = f.provider.setEnabled;
  f.provider.setEnabled = async (...args) => {
    await original(...args);
    throw new Error("Synthetic disable acknowledgment lost");
  };
  await assert.rejects(f.routines.setEnabled(created.id, false, created.revision!), /acknowledgment lost/);
  assert.equal(f.routines.get(created.id).enabled, true);
  const recovered = await f.routines.setEnabled(created.id, false, created.revision!);
  assert.equal(recovered.enabled, false);
  assert.equal(f.counts().changes, 1);
  f.routines.detach(); f.store.close();
});

test("an access edit reserves its schedule before the native ownership read", async () => {
  const f = fixture();
  const created = await f.routines.create(f.input);
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  const original = f.provider.get;
  f.provider.get = async (...args) => { await held; return original(...args); };
  const editing = f.routines.setEnabled(created.id, false, created.revision!);
  await assert.rejects(f.routines.setEnabled(created.id, true, created.revision!), /still being confirmed/);
  release();
  await editing;
  assert.equal(f.counts().changes, 1);
  f.routines.detach(); f.store.close();
});

test("a completed one-time job cannot accidentally replay through the enable control", async () => {
  const f = fixture();
  const created = await f.routines.create(f.input);
  f.changeNative({
    enabled: false, schedule: { kind: "at", at: "2020-01-01T00:00:00.000Z" }, lastRunAt: 1,
  });
  await f.routines.refresh(created.id);
  await assert.rejects(f.routines.setEnabled(created.id, true, created.revision!), /选择新的时间/);
  assert.equal(f.counts().changes, 0);
  f.routines.detach(); f.store.close();
});

test("host cron identity binds one task and cannot borrow a user's concurrent native run", async () => {
  const f = fixture();
  try {
    await f.routines.create(f.input);
    f.changeNative({ runningAt: 10 });
    const input: NativeScheduledRun = {
      trigger: "cron", jobId: "native-job", runId: "scheduled-agent-run",
      sessionId: "native-session", agentId: "atlas", sessionKey: f.native().sessionKey,
    };
    const user = f.store.beginSubmission({
      submissionId: "concurrent-user", botId: f.input.botId,
      conversationId: f.input.conversationId, message: "Independent user turn",
    });
    f.store.acceptSubmission(user.submission.id, "user-native-run", 1);
    f.store.put("runs", { ...f.store.get<Run>("runs", "user-native-run")!, state: "running" });
    const task = (await f.routines.adoptRun(input, 1, () => {}))!;
    assert.notEqual(task.id, user.task.id);
    assert.equal((await f.routines.adoptRun(input, 1, () => {}))?.id, task.id);
    assert.equal(f.store.list<Task>("tasks").length, 2);
    assert.equal(f.store.list("submissions").length, 1);
    assert.equal(f.store.messages(f.input.conversationId).length, 1);
    assert.equal(nativeTask(f.store, input).task.id, task.id);
    await assert.rejects(f.routines.adoptRun({ ...input, runId: "user-native-run" }, 1, () => {}), /already owned/);
    await assert.rejects(f.routines.adoptRun({ ...input, agentId: "other" }, 1, () => {}), /ownership/);
    await assert.rejects(f.routines.adoptRun({ ...input, sessionKey: "other" }, 1, () => {}), /ownership/);
    assert.equal(await f.routines.adoptRun({ ...input, jobId: "kernel-maintenance" }, 1, () => {}), undefined);
    f.store.put("tasks", { ...task, stopRequestedAt: Date.now() });
    assert.throws(() => nativeTask(f.store, input), /authority/);
    await assert.rejects(f.routines.adoptRun(input, 1, () => {}), /no longer active/);
    assert.equal(nativeTask(f.store, { ...input, runId: "user-native-run" }).task.id, user.task.id);
  } finally { f.routines.detach(); f.store.close(); }
});

test("schedule adoption rejects stale kernel responses, changed ownership and inactive native jobs", async () => {
  const f = fixture();
  try {
    await f.routines.create(f.input);
    const input: NativeScheduledRun = {
      trigger: "cron", jobId: "native-job", runId: "scheduled-run",
      sessionId: "native-session", agentId: "atlas", sessionKey: f.native().sessionKey,
    };
    await assert.rejects(f.routines.adoptRun(input, 1, () => {}), /not active/);
    f.changeNative({ runningAt: 10, enabled: false });
    await assert.rejects(f.routines.adoptRun(input, 1, () => {}), /not active/);
    f.changeNative({ enabled: true });
    await assert.rejects(f.routines.adoptRun(input, 1, () => { throw new Error("stale kernel"); }), /stale kernel/);
    f.changeNative({ agentId: "other" });
    await assert.rejects(f.routines.adoptRun(input, 1, () => {}), /ownership/);
    assert.equal(f.store.list("tasks").length, 0);
    assert.equal(f.store.list("runs").length, 0);
  } finally { f.routines.detach(); f.store.close(); }
});

test("pausing scheduled work revokes only its live tasks before the native acknowledgment", async () => {
  const f = fixture();
  try {
    const routine = await f.routines.create(f.input);
    f.changeNative({ runningAt: 10 });
    const input: NativeScheduledRun = {
      trigger: "cron", jobId: "native-job", runId: "scheduled-run",
      sessionId: "session", agentId: "atlas", sessionKey: f.native().sessionKey,
    };
    const task = (await f.routines.adoptRun(input, 1, () => {}))!;
    const user = f.store.beginSubmission({
      submissionId: "live-user", botId: f.input.botId,
      conversationId: f.input.conversationId, message: "Keep working",
    });
    f.store.acceptSubmission(user.submission.id, "user-run", 1);
    f.store.put("runs", { ...f.store.get<Run>("runs", "user-run")!, state: "running" });
    const original = f.provider.setEnabled;
    f.provider.setEnabled = async (...args) => {
      assert.equal(f.store.get<Task>("tasks", task.id)?.status, "stopping");
      assert.throws(() => nativeTask(f.store, input), /authority/);
      assert.equal(nativeTask(f.store, { ...input, runId: "user-run" }).task.id, user.task.id);
      return original(...args);
    };
    await f.routines.setEnabled(f.input.id, false, routine.revision!);
    assert.throws(() => nativeTask(f.store, input), /authority/);
  } finally { f.routines.detach(); f.store.close(); }
});

test("archived Bots can pause schedules but cannot enable or bind another scheduled run", async () => {
  const f = fixture();
  try {
    const created = await f.routines.create(f.input);
    f.store.updateBot(f.input.botId, { archivedAt: Date.now() });
    await f.routines.refresh(created.id);
    const paused = await f.routines.setEnabled(created.id, false, created.revision!);
    assert.equal(paused.enabled, false);
    await assert.rejects(f.routines.setEnabled(created.id, true, paused.revision!), /已归档/);
    await assert.rejects(f.routines.adoptRun({
      trigger: "cron", jobId: "native-job", runId: "archived-run", sessionId: "archived-session",
      agentId: "atlas", sessionKey: f.native().sessionKey,
    }, 1, () => {}), /已归档/);
    assert.equal(f.store.list("tasks").length, 0);
  } finally { f.routines.detach(); f.store.close(); }
});

test("scheduled ownership survives reopening and a new recurrence cannot steal an interrupted task", async () => {
  await mkdir(resolve("local/test-fixtures"), { recursive: true });
  const root = await mkdtemp(resolve("local/test-fixtures/scheduled-ownership-"));
  const path = join(root, "workbench.sqlite");
  const f = fixture(path);
  await f.routines.create(f.input);
  f.changeNative({ runningAt: 10 });
  const input: NativeScheduledRun = {
    trigger: "cron", jobId: "native-job", runId: "first-occurrence",
    sessionId: "native-session", agentId: "atlas", sessionKey: f.native().sessionKey,
  };
  const first = (await f.routines.adoptRun(input, 1, () => {}))!;
  f.store.put("runs", { ...f.store.get<Run>("runs", input.runId)!, state: "interrupted" });
  f.store.updateTask(first.id, "interrupted");
  f.routines.detach(); f.store.close();
  const store = new WorkbenchStore(path);
  const routines = new Routines(store, f.provider);
  try {
    assert.equal(store.ensureRun("second-occurrence", input.sessionKey, 2), undefined);
    const resumed = (await routines.adoptRun(input, 2, () => {}))!;
    assert.equal(resumed.id, first.id);
    assert.equal(store.get<Run>("runs", input.runId)?.state, "running");
    await assert.rejects(routines.adoptRun({ ...input, runId: "conflicting-model-run" }, 2, () => {}), /already belongs/);
    f.changeNative({ runningAt: 20 });
    const second = (await routines.adoptRun({ ...input, runId: "second-occurrence" }, 2, () => {}))!;
    assert.notEqual(second.id, first.id);
    assert.equal(store.list("tasks").length, 2);
    assert.equal(store.list("submissions").length, 0);
  } finally { routines.detach(); store.close(); }
});

test("a stale active-job read cannot undo a pause or grant a new scheduled task", async () => {
  const f = fixture();
  try {
    const created = await f.routines.create(f.input);
    f.changeNative({ runningAt: 10 });
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    const reading = new Promise<void>((done) => { entered = done; });
    const original = f.provider.get;
    let first = true;
    f.provider.get = async (...args) => {
      if (!first) return original(...args);
      first = false;
      const stale = await original(...args);
      entered(); await held; return stale;
    };
    const adopting = f.routines.adoptRun({
      trigger: "cron", jobId: "native-job", runId: "late-run", sessionId: "session",
      agentId: "atlas", sessionKey: f.native().sessionKey,
    }, 1, () => {});
    await reading;
    await f.routines.setEnabled(created.id, false, created.revision!);
    release();
    await assert.rejects(adopting, /changed during run binding/);
    assert.equal(f.routines.get(created.id).enabled, false);
    assert.equal(f.store.list("tasks").length, 0);
  } finally { f.routines.detach(); f.store.close(); }
});

test("schedule edits retain native identity and receipts; a lost acknowledgment retries without another update", async () => {
  const f = fixture();
  try {
    const routine = await f.routines.create(f.input);
    await f.routines.refresh(routine.id);
    const previousReceipts = f.routines.receipts(routine.id);
    const edit = { name: "Revised summary", message: "Revised task", schedule: { kind: "every" as const, everyMs: 120_000 } };
    const original = f.provider.update;
    let updates = 0;
    f.provider.update = async (...args) => {
      updates++;
      await original(...args);
      throw new Error("Synthetic edit acknowledgment lost");
    };
    await assert.rejects(f.routines.update(routine.id, routine.revision!, edit), /acknowledgment lost/);
    const confirmed = await f.routines.update(routine.id, routine.revision!, edit);
    assert.equal(updates, 1);
    assert.equal(confirmed.nativeId, routine.nativeId);
    assert.equal(confirmed.botId, routine.botId);
    assert.equal(confirmed.enabled, true);
    assert.equal(confirmed.message, edit.message);
    assert.deepEqual(f.routines.receipts(routine.id), previousReceipts);
    assert.equal(f.store.list("tasks").length, 0);
    await assert.rejects(f.routines.update(routine.id, routine.revision!, { ...edit, name: "Conflicting edit" }), /schedule changed/);
    assert.equal(updates, 1);
  } finally { f.routines.detach(); f.store.close(); }
});

test("switching a schedule to independent background execution rebuilds the native job on a background session", async () => {
  const f = fixture();
  try {
    const routine = await f.routines.create(f.input);
    const originalSession = f.native().sessionKey;
    let jobs = 0;
    f.provider.remove = async () => {};
    f.provider.create = async (definition) => {
      jobs += 1;
      const next = { ...definition, id: `native-job-${jobs + 1}`, revision: `rev-${jobs + 1}`, enabled: true };
      f.changeNative(next);
      return next;
    };
    const edit = { name: routine.name, message: routine.message, schedule: routine.schedule };
    const background = await f.routines.update(routine.id, routine.revision!, { ...edit, runInBackground: true });
    assert.ok(background.executionConversationId);
    const execution = f.store.get<{ backgroundTaskFor?: { originConversationId: string } }>(
      "conversations", background.executionConversationId!,
    );
    assert.equal(execution?.backgroundTaskFor?.originConversationId, routine.conversationId);
    assert.equal(f.native().sessionKey, f.store.engineSessionKey(background.executionConversationId!, routine.botId));
    assert.notEqual(f.native().sessionKey, originalSession);
    assert.equal(f.routines.get(routine.id).nativeId, "native-job-2");

    const direct = await f.routines.update(routine.id, f.routines.get(routine.id).revision!, {
      ...edit, runInBackground: false,
    });
    assert.equal(direct.executionConversationId, undefined);
    assert.equal(f.native().sessionKey, originalSession);
    assert.equal(f.routines.get(routine.id).nativeId, "native-job-3");
  } finally { f.routines.detach(); f.store.close(); }
});

test("active or invalid schedule edits leave execution and native policy intact", async () => {
  const f = fixture();
  try {
    const routine = await f.routines.create(f.input);
    let updates = 0;
    const original = f.provider.update;
    f.provider.update = async (...args) => { updates++; return original(...args); };
    const edit = { name: "Changed", message: "Updated brief", schedule: f.input.schedule };
    f.changeNative({ runningAt: 1 });
    await assert.rejects(f.routines.update(routine.id, routine.revision!, edit), /先暂停/);
    f.changeNative({ runningAt: undefined });
    await assert.rejects(f.routines.update(routine.id, routine.revision!, { ...edit, name: " " }), /name and task/);
    await assert.rejects(f.routines.update(routine.id, routine.revision!, {
      ...edit, schedule: { kind: "at", at: "2020-01-01T00:00:00Z" },
    }), /future/);
    assert.equal(updates, 0);
    assert.equal(f.routines.get(routine.id).enabled, true);
  } finally { f.routines.detach(); f.store.close(); }
});

test("an older native refresh cannot overwrite a confirmed schedule edit", async () => {
  const f = fixture();
  try {
    const routine = await f.routines.create(f.input);
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    const reading = new Promise<void>((done) => { entered = done; });
    const original = f.provider.get;
    let first = true;
    f.provider.get = async (...args) => {
      if (!first) return original(...args);
      first = false;
      const stale = await original(...args);
      entered(); await held; return stale;
    };
    const refreshing = f.routines.refresh(routine.id);
    await reading;
    const edit = { name: "Confirmed edit", message: "Updated task", schedule: f.input.schedule };
    await f.routines.update(routine.id, routine.revision!, edit);
    release(); await refreshing;
    assert.equal(f.routines.get(routine.id).name, edit.name);
    assert.equal(f.routines.get(routine.id).revision, "edited-revision");
  } finally { f.routines.detach(); f.store.close(); }
});

test("the system daily review is created once and adopts an existing same-named job", async () => {
  const f = fixture();
  try {
    await f.routines.ensureDailyReview(f.input.botId);
    const created = f.routines.list();
    assert.equal(created.length, 1);
    assert.equal(created[0]!.builtinKind, "daily-review");
    assert.equal(created[0]!.enabled, true);
    assert.deepEqual(created[0]!.schedule, { kind: "cron", expr: "0 18 * * *", tz: created[0]!.schedule.kind === "cron" ? created[0]!.schedule.tz : "" });
    await f.routines.ensureDailyReview(f.input.botId);
    assert.equal(f.counts().creates, 1, "A second pass must not create another job");

    // An older manual job with the same name is adopted rather than duplicated.
    const g = fixture();
    try {
      const sessionKey = g.store.engineSessionKey(g.input.conversationId, g.input.botId);
      g.changeNative({
        id: "manual-review", agentId: "atlas", sessionKey, name: "Daily review",
        message: "Daily review · 旧版提示词", schedule: g.input.schedule, enabled: true, revision: "manual-r1",
      });
      await g.routines.discover();
      assert.equal(g.routines.list()[0]!.builtinKind, undefined);
      await g.routines.ensureDailyReview(g.input.botId);
      const adopted = g.routines.list().find((row) => row.builtinKind === "daily-review");
      assert.equal(adopted?.nativeId, "manual-review");
      assert.equal(g.counts().creates, 0);
      // Startup may classify an existing schedule, but does not rewrite user-owned data.
      assert.equal(adopted?.name, "Daily review");
      assert.deepEqual(adopted?.schedule, g.input.schedule);
      assert.equal(adopted?.message, "Daily review · 旧版提示词");
      assert.equal(g.native().message, "Daily review · 旧版提示词");
      assert.equal(g.native().name, "Daily review");
      assert.equal(adopted?.executionConversationId, undefined);
      assert.equal(g.native().sessionKey, sessionKey);
    } finally { g.routines.detach(); g.store.close(); }
  } finally { f.routines.detach(); f.store.close(); }
});

test("built-in routines run in isolated sessions while user schedules keep their own timing", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const jobs = new Map<string, NativeRoutine>();
  const updates: RoutineEdit[] = [];
  let creates = 0;
  let revision = 0;
  const provider: RoutineProvider = {
    async list(agentId) { return [...jobs.values()].filter((job) => job.agentId === agentId); },
    async rebind(id, _revision, sessionKey) {
      const current = jobs.get(id)!;
      jobs.set(id, { ...current, sessionKey, idleOnly: false, revision: `r${++revision}` });
    },
    async create(definition) {
      const job: NativeRoutine = { ...definition, id: `declared-${++creates}`, revision: `r${++revision}`, enabled: true };
      jobs.set(job.id, job);
      return job;
    },
    async get(id) { return jobs.get(id)!; },
    async setEnabled(id, _revision, enabled) {
      const next = { ...jobs.get(id)!, enabled, revision: `r${++revision}` };
      jobs.set(id, next);
      return next;
    },
    async update(id, _revision, changes) {
      updates.push(changes);
      const next = { ...jobs.get(id)!, ...changes, revision: `r${++revision}` };
      jobs.set(id, next);
      return next;
    },
    async remove() {},
    async runNow() { return { runId: null }; },
    async history() { return { entries: [], hasMore: false }; },
  };
  const routines = new Routines(store, provider);
  try {
    // An existing native job is not rebound or rewritten during startup.
    const reviewId = dailyReviewRoutineId(bot.id);
    const declarationKey = `livingbot:${createHash("sha256").update(reviewId).digest("hex")}`;
    jobs.set("legacy-review", {
      id: "legacy-review", agentId: "atlas", declarationKey,
      sessionKey: store.engineSessionKey(conversation.id, bot.id),
      name: DAILY_REVIEW_NAME, message: DAILY_REVIEW_PROMPT,
      schedule: { kind: "cron", expr: DAILY_REVIEW_CRON, tz: "Asia/Shanghai" },
      enabled: true, revision: "r-old",
    });
    await routines.discover();
    assert.equal(routines.get(reviewId).builtinKind, "daily-review");
    assert.equal(routines.get(reviewId).idleOnly, undefined);
    await routines.ensureDailyReview(bot.id);
    assert.equal(jobs.get("legacy-review")!.idleOnly, undefined);
    assert.equal(routines.get(reviewId).idleOnly, undefined);
    assert.equal(jobs.get("legacy-review")!.sessionKey, store.engineSessionKey(conversation.id, bot.id));
    assert.equal(routines.get(reviewId).executionConversationId, undefined);
    assert.deepEqual(updates, [], "Startup does not migrate an existing native schedule");
    await routines.ensureDailyReview(bot.id);
    assert.equal(updates.length, 0, "A second pass leaves the legacy schedule unchanged");

    await routines.ensureBotHealth(bot.id);
    const health = routines.list().find((row) => row.builtinKind === "bot-health")!;
    assert.equal(health.idleOnly, false);
    assert.equal(jobs.get(health.nativeId!)!.idleOnly, false);
    assert.ok(health.executionConversationId);

    // A user-created schedule is not held back by a running user turn.
    await routines.create({
      id: "user-one", botId: bot.id, conversationId: conversation.id,
      name: "User summary", message: "Synthetic task", schedule: { kind: "every", everyMs: 86_400_000 },
    });
    const user = routines.get("user-one");
    assert.equal("idleOnly" in user, false);
    assert.equal(jobs.get(user.nativeId!)!.idleOnly, undefined);
  } finally {
    routines.detach();
    store.close();
  }
});

test("daily maintenance routines are created once per Bot at ten-minute offsets", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const jobs = new Map<string, NativeRoutine>();
  let creates = 0;
  const provider: RoutineProvider = {
    async list(agentId) { return [...jobs.values()].filter((job) => job.agentId === agentId); },
    async create(definition) {
      const job: NativeRoutine = { ...definition, id: `declared-${++creates}`, revision: "one", enabled: true };
      jobs.set(job.id, job);
      return job;
    },
    async get(id) { return jobs.get(id)!; },
    async setEnabled(id, _revision, enabled) {
      const next = { ...jobs.get(id)!, enabled };
      jobs.set(id, next);
      return next;
    },
    async update(id, revision, changes) {
      const next = { ...jobs.get(id)!, ...changes, revision: `${revision}-edited` };
      jobs.set(id, next);
      return next;
    },
    async remove() {},
    async runNow() { return { runId: null }; },
    async history() { return { entries: [], hasMore: false }; },
  };
  const routines = new Routines(store, provider);
  try {
    // A native job created before this feature keeps its schedule and gets the canonical brief.
    const memoryId = memoryOrganizationRoutineId(bot.id);
    const declarationKey = `livingbot:${createHash("sha256").update(memoryId).digest("hex")}`;
    jobs.set("native-memory", {
      id: "native-memory", agentId: "atlas",
      sessionKey: store.engineSessionKey(conversation.id, bot.id),
      name: "记忆整理", message: "旧提示词",
      schedule: { kind: "cron", expr: "10 18 * * *", tz: "Asia/Shanghai" },
      enabled: true, revision: "r1", declarationKey,
    });
    await routines.discover();
    assert.equal(routines.get(memoryId).builtinKind, "memory-organization");
    await routines.ensureMemoryOrganization(bot.id);
    assert.equal(creates, 0, "An existing native job is adopted, not recreated");
    const memory = routines.get(memoryId);
    assert.equal(memory.message, "旧提示词", "Startup classification leaves the native schedule untouched");
    assert.equal(memory.executionConversationId, undefined);
    assert.equal(memory.idleOnly, undefined);
    assert.equal(jobs.get("native-memory")!.sessionKey, store.engineSessionKey(conversation.id, bot.id));
    assert.equal(memory.enabled, true);
    assert.equal(memory.schedule.kind === "cron" ? memory.schedule.expr : "", "10 18 * * *");

    await routines.ensureWorkspaceOrganization(bot.id);
    assert.equal(creates, 1);
    const workspace = routines.get(workspaceOrganizationRoutineId(bot.id));
    assert.equal(workspace.builtinKind, "workspace-organization");
    assert.equal(workspace.name, "工作区整理");
    assert.equal(workspace.message, WORKSPACE_ORGANIZATION_PROMPT);
    assert.equal(workspace.enabled, true);
    assert.equal(workspace.schedule.kind === "cron" ? workspace.schedule.expr : "", "20 18 * * *");

    await routines.ensureMemoryOrganization(bot.id);
    await routines.ensureWorkspaceOrganization(bot.id);
    assert.equal(creates, 1, "A second pass must not create another job");
  } finally {
    routines.detach();
    store.close();
  }
});
test("startup leaves existing built-in schedules unchanged", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const jobs = new Map<string, NativeRoutine>();
  let creates = 0;
  let updates = 0;
  let revision = 0;
  let limited = true;
  const provider: RoutineProvider = {
    async list(agentId) { return [...jobs.values()].filter((job) => job.agentId === agentId); },
    async rebind(id, _revision, sessionKey) {
      jobs.set(id, { ...jobs.get(id)!, sessionKey, idleOnly: false, revision: `r${++revision}` });
    },
    async create(definition) {
      const job: NativeRoutine = { ...definition, id: `declared-${++creates}`, revision: `r${++revision}`, enabled: true };
      jobs.set(job.id, job);
      return job;
    },
    async get(id) { return jobs.get(id)!; },
    async setEnabled(id, _revision, enabled) {
      const next = { ...jobs.get(id)!, enabled, revision: `r${++revision}` };
      jobs.set(id, next);
      return next;
    },
    async update(id, _revision, changes) {
      updates++;
      if (limited) {
        limited = false;
        throw new Error("rate limit exceeded for cron.update; retry after 0s");
      }
      const next = { ...jobs.get(id)!, ...changes, revision: `r${++revision}` };
      jobs.set(id, next);
      return next;
    },
    async remove() {},
    async runNow() { return { runId: null }; },
    async history() { return { entries: [], hasMore: false }; },
  };
  const routines = new Routines(store, provider);
  try {
    const reviewId = dailyReviewRoutineId(bot.id);
    const declarationKey = `livingbot:${createHash("sha256").update(reviewId).digest("hex")}`;
    jobs.set("legacy-review", {
      id: "legacy-review", agentId: "atlas", declarationKey,
      sessionKey: store.engineSessionKey(conversation.id, bot.id),
      name: DAILY_REVIEW_NAME, message: `${DAILY_REVIEW_PROMPT} old version`,
      schedule: { kind: "cron", expr: DAILY_REVIEW_CRON, tz: "Asia/Shanghai" },
      enabled: true, revision: "r-old",
    });
    await routines.discover();
    await routines.ensureBuiltinRoutines();
    assert.equal(updates, 0, "Existing schedules are not migrated during startup");
    assert.equal(jobs.get("legacy-review")!.idleOnly, undefined);
    assert.equal(routines.get(reviewId).idleOnly, undefined);
    assert.equal(routines.get(reviewId).executionConversationId, undefined);
    assert.equal(jobs.get("legacy-review")!.sessionKey, store.engineSessionKey(conversation.id, bot.id));
    for (const kind of ["bot-health", "memory-organization", "workspace-organization"]) {
      const row = routines.list().find((entry) => entry.botId === bot.id && entry.builtinKind === kind);
      assert.equal(row?.idleOnly, false, `${kind} is isolated from the main conversation`);
      assert.ok(row?.executionConversationId);
      assert.equal(row?.state, "ready");
    }
  } finally {
    routines.detach();
    store.close();
  }
});

test("a schedule the kernel left unbound is rebound into the panel, never dropped", async () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const home = store.privateConversation(bot.id);
    let native: NativeRoutine | undefined;
    const rebound: { id: string; sessionKey: string }[] = [];
    const provider: RoutineProvider = {
      async list(agentId) {
        return native && native.agentId === agentId && native.sessionKey ? [native] : [];
      },
      async listUnbound(agentId) {
        return native && native.agentId === agentId && !native.sessionKey
          ? [{ id: native.id, revision: native.revision }] : [];
      },
      async rebind(id, revision, sessionKey) {
        rebound.push({ id, sessionKey });
        native = { ...native!, sessionKey, revision: "rev-rebound" };
      },
      async create() { throw new Error("must adopt, not create"); },
      async get() { return native!; },
      async setEnabled() { return native!; },
      async update() { return native!; },
      async remove() {},
      async runNow() { return { runId: null }; },
      async history() { return { entries: [], hasMore: false }; },
    };
    const routines = new Routines(store, provider);
    try {
      native = {
        id: "detached-job", agentId: "atlas", sessionKey: "", name: "夜报", message: "Synthetic",
        schedule: { kind: "cron", expr: "0 22 * * *", tz: "Asia/Shanghai" }, enabled: true, revision: "detached-r1",
      };
      await routines.discover();
      assert.deepEqual(rebound, [{ id: "detached-job", sessionKey: store.engineSessionKey(home.id, bot.id) }]);
      const adopted = routines.get("native:detached-job");
      assert.equal(adopted.conversationId, home.id);
      assert.equal(adopted.state, "ready");
      // A second pass is a no-op: the schedule is bound now and stays a single task.
      await routines.discover();
      assert.equal(rebound.length, 1);
      assert.equal(routines.list().length, 1);
    } finally { routines.detach(); }
  } finally { store.close(); }
});

test("a manual run of a built-in routine starts in its independent session while the main turn is busy", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const jobs = new Map<string, NativeRoutine>();
  let runs = 0;
  const provider: RoutineProvider = {
    async list(agentId) { return [...jobs.values()].filter((job) => job.agentId === agentId); },
    async create(definition) {
      const job: NativeRoutine = { ...definition, id: `job-${jobs.size + 1}`, revision: "one", enabled: true };
      jobs.set(job.id, job);
      return job;
    },
    async get(id) { return jobs.get(id)!; },
    async setEnabled(id, _revision, enabled) { return { ...jobs.get(id)!, enabled }; },
    async update(id, _revision, changes) { return { ...jobs.get(id)!, ...changes }; },
    async remove() {},
    async runNow() { runs += 1; return { runId: `manual-${runs}` }; },
    async history() { return { entries: [], hasMore: false }; },
  };
  const routines = new Routines(store, provider);
  try {
    await routines.create({
      id: "builtin:daily-review:atlas", botId: bot.id, conversationId: conversation.id,
      name: "Daily review", message: "Synthetic review", builtinKind: "daily-review",
      schedule: { kind: "cron", expr: "0 18 * * *", tz: "Asia/Shanghai" },
    });
    await routines.create({
      id: "user-schedule", botId: bot.id, conversationId: conversation.id,
      name: "User schedule", message: "Synthetic work",
      schedule: { kind: "cron", expr: "0 9 * * *", tz: "Asia/Shanghai" },
    });
    const task: Task = {
      id: "turn-1", botId: bot.id, conversationId: conversation.id, reportConversationId: conversation.id,
      title: "User turn", status: "running", turnSeq: 1, createdAt: 1, updatedAt: 1,
    };
    store.put<Task>("tasks", task);

    const review = routines.get("builtin:daily-review:atlas");
    assert.equal(review.idleOnly, false);
    assert.ok(review.executionConversationId);
    assert.deepEqual(await routines.testRun(review.id, review.revision!), { runId: "manual-1" });
    assert.equal(runs, 1, "The main conversation does not block isolated built-in work");
    assert.deepEqual(await routines.testRun(review.id, review.revision!), { runId: "manual-2" });
    // A user schedule is not held back by a running turn.
    const user = routines.get("user-schedule");
    assert.deepEqual(await routines.testRun(user.id, user.revision!), { runId: "manual-3" });

    store.put<Task>("tasks", { ...task, status: "completed", updatedAt: 2 });
    assert.equal(runs, 3, "No deferred retry is installed for isolated work");
  } finally {
    routines.detach();
    store.close();
  }
});

test("an invalid built-in is attempted once per sync, not forgotten on the next sync", async () => {
  const { store, routines, provider } = fixture();
  let attempts = 0;
  provider.create = async () => {
    attempts++;
    throw Object.assign(new Error("invalid configuration"), { code: "INVALID_REQUEST", retryable: false });
  };
  try {
    const rejected = await routines.ensureBuiltinRoutines();
    assert.equal(rejected.size, 1);
    await routines.reconcile(rejected);
    assert.equal(attempts, 1);
    assert.match(routines.list()[0]!.error!, /invalid configuration/);
    await routines.ensureBuiltinRoutines();
    assert.equal(attempts, 2);
  } finally {
    routines.detach();
    store.close();
  }
});
