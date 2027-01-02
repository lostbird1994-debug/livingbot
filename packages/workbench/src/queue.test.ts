import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { Acceptance, HistoryPage, Submission } from "../../kernel-runtime/src/contracts.ts";
import type { QueuedMessage, Run, SubmissionRecord } from "./contracts.ts";
import { WorkbenchStore } from "./store.ts";
import { WorkbenchService } from "./service.ts";

class QueueKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  maintenance = false;
  sent: Submission[] = [];
  /** Holds every send until resolved, like a kernel that has not answered yet. */
  gate: Promise<void> | undefined;
  /** Each entry rejects one send before a later retry can succeed. */
  failures: Error[] = [];
  async request<T = unknown>(method: string): Promise<T> {
    return (method === "question.list" ? { questions: [] } : []) as T;
  }
  async send(input: Submission): Promise<Acceptance> {
    this.sent.push(input);
    if (this.gate) await this.gate;
    const failure = this.failures.shift();
    if (failure) throw failure;
    return { runId: input.idempotencyKey, status: "started" };
  }
  async recoverHistory(): Promise<HistoryPage> { return { messages: [] }; }
  async abort(): Promise<unknown> { return {}; }
}

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const atlas = store.createBot({ name: "Atlas" });
  const moss = store.createBot({ name: "Moss" });
  const privateId = store.privateConversation(atlas.id).id;
  const group = store.createConversation("group", [atlas.id, moss.id], "Project");
  const kernel = new QueueKernel();
  const service = new WorkbenchService(store, kernel);
  return { store, atlas, moss, privateId, group, kernel, service };
}

function startRun(f: { store: WorkbenchStore; kernel: QueueKernel }, runId: string) {
  const run = f.store.get<Run>("runs", runId);
  assert.ok(run, `missing run ${runId}`);
  f.kernel.emit("observation", { type: "frame", generation: 1, frame: {
    event: "agent",
    payload: { runId, sessionKey: run.sessionKey, stream: "lifecycle", data: { phase: "start" } },
  } });
}

function endRun(f: { store: WorkbenchStore; kernel: QueueKernel }, runId: string, state = "final") {
  const run = f.store.get<Run>("runs", runId);
  assert.ok(run, `missing run ${runId}`);
  f.kernel.emit("observation", { type: "frame", generation: 1, frame: {
    event: "chat",
    payload: {
      runId,
      sessionKey: run.sessionKey,
      state,
      message: { role: "assistant", content: state === "final" ? "done" : "" },
    },
  } });
}

async function until(check: () => boolean, timeout = 1000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("a busy chat queues new composer messages in order without sending them", async () => {
  const f = fixture();
  try {
    const first = await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "first",
    });
    assert.equal(first.queued, false);
    assert.equal(f.kernel.sent.length, 1);

    const second = await f.service.submitFromUser({
      submissionId: "u2", conversationId: f.privateId, botId: f.atlas.id, message: "second",
      draftText: "second draft", draftBindings: [{ start: 0, end: 0 }],
      mentions: [{ kind: "bot", id: f.moss.id, name: "Moss" }], imageHandling: "file",
    });
    assert.equal(second.queued, true);
    if (!second.queued) return;
    assert.equal(second.item.id, "u2");
    assert.equal(second.item.position, 0);
    assert.equal(second.item.draftText, "second draft");
    assert.deepEqual(second.item.draftBindings, [{ start: 0, end: 0 }]);
    assert.equal(second.item.imageHandling, "file");
    assert.equal(f.kernel.sent.length, 1);
    // Repeating the same client nonce returns the same waiting item instead of a duplicate.
    const retry = await f.service.submitFromUser({
      submissionId: "u2", conversationId: f.privateId, botId: f.atlas.id, message: "second",
    });
    assert.equal(retry.queued, true);
    if (retry.queued) assert.equal(retry.item.id, "u2");

    const third = await f.service.submitFromUser({
      submissionId: "u3", conversationId: f.privateId, botId: f.atlas.id, message: "third",
    });
    assert.equal(third.queued, true);
    const state = f.service.queueState(f.privateId);
    assert.deepEqual(state.items.map((item) => item.id), ["u2", "u3"]);
    assert.equal(state.paused, false);
    // A caller asking for an explicit delivery mode is never queued.
    const steer = await f.service.submitFromUser({
      submissionId: "u4", conversationId: f.privateId, botId: f.atlas.id, message: "steer",
      queueMode: "steer",
    });
    assert.equal(steer.queued, false);
    assert.equal(f.kernel.sent.length, 2);
  } finally { f.service.detach(); f.store.close(); }
});

test("finishing a turn drains waiting messages in order, one at a time", async () => {
  const f = fixture();
  try {
    await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "first",
    });
    startRun(f, "u1");
    await f.service.submitFromUser({
      submissionId: "u2", conversationId: f.privateId, botId: f.atlas.id, message: "second",
    });
    await f.service.submitFromUser({
      submissionId: "u3", conversationId: f.privateId, botId: f.atlas.id, message: "third",
    });
    assert.equal(f.kernel.sent.length, 1);
    endRun(f, "u1");
    await until(() => f.kernel.sent.length === 2);
    assert.match(f.kernel.sent[1]!.message, /second/u);
    assert.equal(f.kernel.sent[1]!.queueMode, "followup");
    // The second turn is still running, so the third message keeps waiting.
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(f.kernel.sent.length, 2);
    assert.deepEqual(f.service.queueState(f.privateId).items.map((item) => item.id), ["u3"]);
    startRun(f, "u2");
    endRun(f, "u2");
    await until(() => f.kernel.sent.length === 3);
    assert.match(f.kernel.sent[2]!.message, /third/u);
    await until(() => f.service.queueState(f.privateId).items.length === 0);
  } finally { f.service.detach(); f.store.close(); }
});

test("Stop pauses waiting messages until the paper plane or a new composer message", async () => {
  const f = fixture();
  try {
    await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "first",
    });
    startRun(f, "u1");
    await f.service.submitFromUser({
      submissionId: "u2", conversationId: f.privateId, botId: f.atlas.id, message: "second",
    });
    const task = f.store.find<{ id: string }>("tasks", "conversationId", f.privateId)[0]!;
    await f.service.cancel(task.id);
    assert.equal(f.service.queueState(f.privateId).paused, true);
    endRun(f, "u1", "aborted");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(f.kernel.sent.length, 1, "a paused queue must not auto-send");
    // Paper plane sends the waiting message now and lifts the pause.
    const outcome = await f.service.sendQueuedNow(f.privateId, "u2");
    assert.deepEqual(outcome, { sent: true });
    assert.equal(f.kernel.sent.length, 2);
    assert.equal(f.kernel.sent[1]!.queueMode, "followup");
    assert.match(f.kernel.sent[1]!.message, /second/u);
    assert.equal(f.service.queueState(f.privateId).paused, false);
    assert.equal(f.service.queueState(f.privateId).items.length, 0);

    // A new composer message also lifts the pause: a waiting message follows once it finishes.
    const paused = f.service;
    await paused.submitFromUser({
      submissionId: "u5", conversationId: f.privateId, botId: f.atlas.id, message: "busy",
    });
    await paused.submitFromUser({
      submissionId: "u6", conversationId: f.privateId, botId: f.atlas.id, message: "waiting",
    });
    await paused.cancel(f.store.find<{ id: string }>("tasks", "conversationId", f.privateId)[0]!.id);
    assert.equal(paused.queueState(f.privateId).paused, true);
    const fresh = await paused.submitFromUser({
      submissionId: "u7", conversationId: f.privateId, botId: f.atlas.id, message: "resume",
    });
    assert.equal(paused.queueState(f.privateId).paused, false);
    assert.equal(fresh.queued, true, "the chat is still stopping, so the new message waits too");
  } finally { f.service.detach(); f.store.close(); }
});

test("paper plane, pencil, delete and drag reorder operate on waiting messages", async () => {
  const f = fixture();
  try {
    await f.service.submitFromUser({
      submissionId: "u0", conversationId: f.privateId, botId: f.atlas.id, message: "running",
    });
    startRun(f, "u0");
    for (const id of ["u1", "u2", "u3"]) {
      await f.service.submitFromUser({
        submissionId: id, conversationId: f.privateId, botId: f.atlas.id, message: `msg ${id}`,
        draftText: `draft ${id}`,
      });
    }
    const reordered = f.service.reorderQueue(f.privateId, ["u3", "u1", "u2"]);
    assert.deepEqual(reordered.map((item) => item.id), ["u3", "u1", "u2"]);
    assert.deepEqual(f.service.queueState(f.privateId).items.map((item) => item.id), ["u3", "u1", "u2"]);
    assert.throws(() => f.service.reorderQueue(f.privateId, ["u3", "u1"]), /Invalid queue order/u);

    const withdrawn = f.service.withdrawQueuedMessage(f.privateId, "u2");
    assert.equal(withdrawn.draftText, "draft u2");
    assert.deepEqual(f.service.queueState(f.privateId).items.map((item) => item.id), ["u3", "u1"]);

    f.service.removeQueuedMessage(f.privateId, "u1");
    assert.deepEqual(f.service.queueState(f.privateId).items.map((item) => item.id), ["u3"]);

    await f.service.sendQueuedNow(f.privateId, "u3");
    assert.equal(f.kernel.sent.length, 2);
    assert.equal(f.kernel.sent[1]!.queueMode, "steer", "a live user turn takes a steered message");
    assert.match(f.kernel.sent[1]!.message, /msg u3/u);
    assert.equal(f.service.queueState(f.privateId).items.length, 0);
  } finally { f.service.detach(); f.store.close(); }
});

test("paper plane leaves a message in line while a scheduled task is running", async () => {
  const f = fixture();
  try {
    const now = Date.now();
    f.store.put("tasks", {
      id: "scheduled:review", botId: f.atlas.id, conversationId: f.privateId,
      title: "Daily review", status: "running",
      routine: { id: "r", jobId: "j", sessionId: "s", occurrenceId: "cron:j:1", runId: "run:r" },
      createdAt: now, updatedAt: now,
    });
    await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "for later",
    });
    assert.deepEqual(f.service.queueState(f.privateId).items.map((item) => item.id), ["u1"]);
    const blocked = await f.service.sendQueuedNow(f.privateId, "u1");
    assert.deepEqual(blocked, { sent: false, reason: "busy" });
    assert.equal(f.kernel.sent.length, 0);
    assert.deepEqual(f.service.queueState(f.privateId).items.map((item) => item.id), ["u1"],
      "the message stays first in line instead of steering into the scheduled run");

    f.store.updateTask("scheduled:review", "completed");
    const sent = await f.service.sendQueuedNow(f.privateId, "u1");
    assert.deepEqual(sent, { sent: true });
    assert.equal(f.kernel.sent.length, 1);
    assert.equal(f.kernel.sent[0]!.queueMode, "followup");
    assert.equal(f.service.queueState(f.privateId).items.length, 0);
  } finally { f.service.detach(); f.store.close(); }
});

test("a group message waits while any recipient is busy and is sent to its recipients after", async () => {
  const f = fixture();
  try {
    const hold = await f.service.submitGroupFromUser({
      submissionId: "hold", conversationId: f.group.id,
      botIds: [f.atlas.id], message: "hold Atlas",
    });
    assert.equal(hold.queued, false);
    const holdRun = f.kernel.sent[0]!.idempotencyKey;
    startRun(f, holdRun);
    const first = await f.service.submitGroupFromUser({
      submissionId: "g1", conversationId: f.group.id,
      botIds: [f.atlas.id, f.moss.id], message: "group question",
    });
    assert.equal(first.queued, true);
    if (first.queued) {
      assert.deepEqual(first.item.botIds, [f.atlas.id, f.moss.id]);
      assert.equal(first.item.conversationId, f.group.id);
    }
    // Moss alone is idle, so a message that only addresses Moss goes straight through.
    const direct = await f.service.submitGroupFromUser({
      submissionId: "g2", conversationId: f.group.id,
      botIds: [f.moss.id], message: "only Moss",
    });
    assert.equal(direct.queued, false);
    const mossRun = f.kernel.sent.find((entry) => entry.message.includes("only Moss"))!.idempotencyKey;
    startRun(f, mossRun);
    endRun(f, holdRun);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Moss is still answering its own question, so the group message waits for both recipients.
    assert.equal(f.kernel.sent.filter((entry) => entry.message.includes("group question")).length, 0);
    endRun(f, mossRun);
    await until(() => f.kernel.sent.filter((entry) => entry.message.includes("group question")).length === 2);
    assert.deepEqual(
      f.kernel.sent.filter((entry) => entry.message.includes("group question"))
        .map((entry) => entry.sessionOwner?.agentId).sort(),
      [f.atlas.agentId, f.moss.agentId].sort(),
    );
  } finally { f.service.detach(); f.store.close(); }
});

test("queued messages survive a restart and drain once the service reconciles", async () => {
  const f = fixture();
  try {
    await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "first",
    });
    startRun(f, "u1");
    await f.service.submitFromUser({
      submissionId: "u2", conversationId: f.privateId, botId: f.atlas.id, message: "after restart",
      draftText: "after restart",
    });
    f.service.detach();
    // A new kernel process starts: the old turn is interrupted while the queue stays durable.
    const kernel = new QueueKernel();
    kernel.generation = 2;
    const restarted = new WorkbenchService(f.store, kernel);
    kernel.emit("observation", { type: "phase", phase: "starting", generation: 2 });
    try {
      await restarted.reconcile();
      await until(() => kernel.sent.length === 1);
      assert.match(kernel.sent[0]!.message, /after restart/u);
      await until(() => restarted.queueState(f.privateId).items.length === 0);
    } finally {
      restarted.detach();
      f.store.close();
    }
  } finally { try { f.service.detach(); } catch {} }
});

test("a queued message leaves the strip in the same step that puts its bubble in the chat", async () => {
  const f = fixture();
  try {
    await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "first",
    });
    startRun(f, "u1");
    await f.service.submitFromUser({
      submissionId: "u2", conversationId: f.privateId, botId: f.atlas.id, message: "second",
    });
    assert.deepEqual(f.service.queueState(f.privateId).items.map((item) => item.id), ["u2"]);

    let release!: () => void;
    f.kernel.gate = new Promise<void>((resolve) => { release = resolve; });
    endRun(f, "u1");
    await until(() => f.kernel.sent.length === 2);
    // The kernel has not answered yet, but the chat already shows the message and the strip is empty.
    assert.deepEqual(f.service.queueState(f.privateId).items, []);
    assert.ok(f.store.get("messages", "input:u2"), "the bubble appears with the queue row leaving");
    release();
    await until(() => f.store.get<SubmissionRecord>("submissions", "u2")?.state === "accepted");
  } finally {
    f.kernel.gate = undefined;
    f.service.detach();
    f.store.close();
  }
});

test("a delivery failure after the bubble is shown leaves no stale strip row and recovery sends it once", async () => {
  const f = fixture();
  try {
    await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "first",
    });
    startRun(f, "u1");
    await f.service.submitFromUser({
      submissionId: "u2", conversationId: f.privateId, botId: f.atlas.id, message: "second",
    });
    f.kernel.failures.push(new Error("kernel offline"));
    endRun(f, "u1");
    await until(() => f.kernel.sent.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(f.kernel.sent.length, 2, "the failed send is not immediately hammered");
    assert.deepEqual(f.service.queueState(f.privateId).items, []);
    assert.ok(f.store.get("messages", "input:u2"), "the bubble stays in the chat");
    assert.equal(f.store.get<SubmissionRecord>("submissions", "u2")?.state, "pending");

    await f.service.reconcile();
    await until(() => f.store.get<SubmissionRecord>("submissions", "u2")?.state === "accepted");
    const bubbles = f.store.messages(f.privateId).filter((message) => message.id === "input:u2");
    assert.equal(bubbles.length, 1, "recovery reuses the same message instead of duplicating it");
    assert.deepEqual(f.service.queueState(f.privateId).items, []);
  } finally {
    f.service.detach();
    f.store.close();
  }
});

test("a dispatch failure before the bubble is shown keeps the waiting item with its error", async () => {
  const f = fixture();
  try {
    await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "first",
    });
    startRun(f, "u1");
    // No file store is wired, so delivering a queued row that names an attachment fails validation
    // before beginSubmission: nothing reached the transcript, so the message must stay in line.
    f.store.put<QueuedMessage>("queuedMessages", {
      id: "u2", conversationId: f.privateId, botId: f.atlas.id, botIds: [f.atlas.id],
      text: "needs a file", attachmentIds: ["missing-artifact"], position: 0, createdAt: 1, updatedAt: 1,
    });
    endRun(f, "u1");
    await until(() => {
      const item = f.store.get<QueuedMessage>("queuedMessages", "u2");
      return item?.error !== undefined;
    });
    const item = f.store.get<QueuedMessage>("queuedMessages", "u2");
    assert.equal(item?.error, "File storage is unavailable");
    assert.equal(typeof item?.failedAt, "number");
    assert.equal(f.store.get("messages", "input:u2"), undefined);
    assert.deepEqual(f.service.queueState(f.privateId).items.map((entry) => entry.id), ["u2"]);
  } finally {
    f.service.detach();
    f.store.close();
  }
});

test("a queued group message leaves the strip with its bubble before recipients are dispatched", async () => {
  const f = fixture();
  try {
    const hold = await f.service.submitGroupFromUser({
      submissionId: "hold", conversationId: f.group.id, botIds: [f.atlas.id], message: "hold Atlas",
    });
    assert.equal(hold.queued, false);
    const holdRun = f.kernel.sent[0]!.idempotencyKey;
    startRun(f, holdRun);
    const queued = await f.service.submitGroupFromUser({
      submissionId: "g1", conversationId: f.group.id, botIds: [f.atlas.id], message: "group question",
    });
    assert.equal(queued.queued, true);
    assert.equal(f.service.queueState(f.group.id).items.length, 1);

    let release!: () => void;
    f.kernel.gate = new Promise<void>((resolve) => { release = resolve; });
    endRun(f, holdRun);
    await until(() => f.kernel.sent.filter((entry) => entry.message.includes("group question")).length === 1);
    assert.deepEqual(f.service.queueState(f.group.id).items, []);
    assert.ok(f.store.get("messages", "group-input:g1"), "the group bubble is in the transcript");
    release();
    await until(() => f.service.queueState(f.group.id).items.length === 0);
  } finally {
    f.kernel.gate = undefined;
    f.service.detach();
    f.store.close();
  }
});

test("a restart after beginSubmission drains the pending submission without a duplicate bubble", async () => {
  const f = fixture();
  try {
    await f.service.submitFromUser({
      submissionId: "u1", conversationId: f.privateId, botId: f.atlas.id, message: "first",
    });
    startRun(f, "u1");
    await f.service.submitFromUser({
      submissionId: "u2", conversationId: f.privateId, botId: f.atlas.id, message: "after crash",
    });
    f.kernel.gate = new Promise<void>(() => undefined);
    endRun(f, "u1");
    await until(() => f.kernel.sent.length === 2);
    assert.equal(f.store.get<SubmissionRecord>("submissions", "u2")?.state, "pending");
    f.service.detach();

    const kernel = new QueueKernel();
    kernel.generation = 2;
    const restarted = new WorkbenchService(f.store, kernel);
    kernel.emit("observation", { type: "phase", phase: "starting", generation: 2 });
    try {
      await restarted.reconcile();
      await until(() => kernel.sent.length === 1);
      assert.match(kernel.sent[0]!.message, /after crash/u);
      await until(() => f.store.get<SubmissionRecord>("submissions", "u2")?.state === "accepted");
      assert.deepEqual(restarted.queueState(f.privateId).items, []);
      assert.equal(
        f.store.messages(f.privateId).filter((message) => message.id === "input:u2").length,
        1,
      );
    } finally {
      restarted.detach();
    }
  } finally {
    f.service.detach();
    f.store.close();
  }
});

test("a rejected beginSubmission rolls the queue row back into place", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas" });
    const conversationId = store.privateConversation(bot.id).id;
    store.put<QueuedMessage>("queuedMessages", {
      id: "q1", conversationId, botId: bot.id, botIds: [bot.id],
      text: "hello", position: 0, createdAt: 1, updatedAt: 1,
    });
    assert.throws(() => store.beginSubmission({
      submissionId: "q1", conversationId, botId: bot.id, message: "hello",
      voicePlayback: { messageId: "missing", heardText: "x" },
    }), /Invalid voice playback receipt/u);
    assert.ok(store.get("queuedMessages", "q1"), "the row survives the rolled-back transaction");
  } finally {
    store.close();
  }
});


test("startup queues survive reconnect, coalesce retries and honour withdrawal before dispatch", async () => {
  const f = fixture();
  try {
    f.kernel.phase = "connecting";
    const input = { submissionId: "boot", conversationId: f.privateId, botId: f.atlas.id, message: "first" };
    await f.service.submitFromUser({ ...input, submissionId: "withdraw" });
    assert.equal((await f.service.submitFromUser(input)).queued, true);
    assert.equal((await f.service.submitFromUser(input)).queued, true);
    assert.deepEqual(await f.service.sendQueuedNow(f.privateId, "boot"), { sent: false, reason: "busy" });
    f.service.removeQueuedMessage(f.privateId, "withdraw");
    const group = await f.service.submitGroupFromUser({ submissionId: "group-boot", conversationId: f.group.id,
      botIds: [f.moss.id], message: "group message" });
    assert.equal(group.queued, true);
    assert.equal(f.kernel.sent.length, 0);
    f.service.detach();
    f.service = new WorkbenchService(f.store, f.kernel);
    f.kernel.phase = "ready";
    f.kernel.emit("observation", { type: "ready", generation: 1 });
    await until(() => f.kernel.sent.length === 2);
    await f.service.reconcile();
    assert.equal(f.kernel.sent.length, 2);
    assert.equal(f.store.messages(f.privateId).length, 1);
    assert.equal(f.store.messages(f.group.id).length, 1);
    assert.equal(f.store.list("queuedMessages").length, 0);
  } finally { f.service.detach(); f.store.close(); }
});

test("startup skips terminal history, keeps interrupted and pending work, and gaps still repair all", async () => {
  const f = fixture();
  try {
    for (const state of ["completed", "cancelled", "failed", "interrupted", "queued", "running", "waiting", "stopping"]) {
      f.store.put("runs", { id: state, state, sessionKey: state });
    }
    f.store.put("submissions", { id: "pending", state: "pending", sessionKey: "pending" });
    f.store.put("submissions", { id: "old", state: "accepted", sessionKey: "completed" });
    assert.deepEqual(f.store.sessionKeys(true).sort(), ["interrupted", "pending", "queued", "running", "stopping", "waiting"]);
    assert.equal(f.store.sessionKeys().length, 9);
  } finally { f.service.detach(); f.store.close(); }
});
