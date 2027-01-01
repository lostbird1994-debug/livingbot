import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { Acceptance, HistoryPage, Submission } from "../../kernel-runtime/src/contracts.ts";
import type {
  NativeRoutine,
  RoutineDefinition,
  RoutineOutcome,
  RoutineProvider,
} from "../../kernel-runtime/src/routines.ts";
import type { Bot, Conversation, Interaction, Message, Run, Task } from "./contracts.ts";
import type { InteractionGateway } from "./interactions.ts";
import type { NativeScheduledRun } from "./routines.ts";
import { Interactions } from "./interactions.ts";
import { EngineProjector } from "./projector.ts";
import { Routines } from "./routines.ts";
import { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";

function gateway(generation = 1) {
  const calls: { method: string; params: unknown }[] = [];
  const value: InteractionGateway = {
    generation,
    async request<T>(method: string, params: unknown): Promise<T> {
      calls.push({ method, params });
      return (method === "question.list" ? { questions: [] } : method === "exec.approval.list" ? [] : { status: "answered" }) as T;
    },
  };
  return { gateway: value, calls };
}

function questionPayload(sessionKey: string, runId: string, id = "q1") {
  return {
    id, sessionKey, runId,
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 60_000,
    questions: [{
      questionId: "choice", header: "Choice", question: "继续吗？",
      options: [{ label: "继续", value: "go" }, { label: "停止", value: "stop" }],
    }],
  };
}

test("an orphaned native question adopts its session and renders a card the reader can answer", async () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const sessionKey = store.engineSessionKey(conversation.id, bot.id);
    const { gateway: g, calls } = gateway();
    const interactions = new Interactions(store, g);
    interactions.frame({ event: "question.requested", payload: questionPayload(sessionKey, "resume-question") }, 1);

    const run = store.get<Run>("runs", "resume-question");
    assert.ok(run, "the orphan run is adopted");
    assert.equal(run.sessionKey, sessionKey);
    assert.equal(run.state, "waiting");
    const task = store.get<Task>("tasks", run.taskId);
    assert.ok(task);
    assert.equal(task.continuation?.source, "kernel");
    assert.equal(task.conversationId, conversation.id);
    assert.equal(task.botId, bot.id);
    assert.equal(task.reportConversationId, conversation.id);
    assert.equal(task.status, "waiting");
    assert.equal(typeof task.turnSeq, "number");

    const prompt = store.get<Interaction>("interactions", "question:q1");
    assert.equal(prompt?.taskId, task.id);
    assert.equal(prompt?.status, "pending");
    assert.equal(prompt?.conversationId, conversation.id);

    const answered = await interactions.resolve("question:q1", task.id, {
      resolutionId: "answer-one", answers: { choice: ["go"] },
    });
    assert.equal(answered.status, "answered");
    assert.equal(calls[0]?.method, "question.resolve");
    assert.equal(store.get<Task>("tasks", task.id)?.status, "running");
  } finally {
    store.close();
  }
});

test("an orphaned native reply becomes visible, notifies, and an empty final is not a failure", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const sessionKey = store.engineSessionKey(conversation.id, bot.id);
    const projector = new EngineProjector(store);

    projector.frame(1, {
      event: "agent",
      payload: { runId: "resume-reply", sessionKey, stream: "assistant", data: { text: "后台完成" } },
    });
    projector.frame(1, {
      event: "chat",
      payload: {
        runId: "resume-reply", sessionKey, state: "final",
        message: { role: "assistant", content: "后台完成" },
      },
    });
    const run = store.get<Run>("runs", "resume-reply");
    assert.ok(run);
    const task = store.get<Task>("tasks", run.taskId)!;
    assert.equal(task.continuation?.source, "kernel");
    assert.equal(store.get<Run>("runs", run.id)?.state, "completed");
    assert.equal(store.get<Task>("tasks", task.id)?.status, "completed");
    const messages = store.messages(conversation.id);
    assert.ok(messages.some((message) =>
      message.role === "assistant" && message.blocks.some((block) => block.kind === "text" && block.text.includes("后台完成"))));
    const notification = store.get<{ id: string; taskId: string; outcome: string }>("notifications", "result:resume-reply");
    assert.equal(notification?.taskId, task.id);
    assert.equal(notification?.outcome, "completed");
    assert.equal(store.readState(conversation.id).unread, true);

    // A finish without any reply text is still a completed turn, never "unconfirmed-empty-result".
    projector.frame(1, {
      event: "chat",
      payload: {
        runId: "resume-empty", sessionKey, state: "final",
        message: { role: "assistant", content: "" },
      },
    });
    const emptyRun = store.get<Run>("runs", "resume-empty");
    assert.ok(emptyRun);
    const emptyTask = store.get<Task>("tasks", emptyRun.taskId)!;
    assert.notEqual(emptyTask.id, task.id);
    assert.equal(emptyTask.status, "completed");
    assert.equal(emptyTask.error, undefined);
  } finally {
    store.close();
  }
});

test("unknown, hidden, archived, deleted and delegated sessions are never adopted", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const sessionKey = store.engineSessionKey(conversation.id, bot.id);

    assert.equal(store.adoptContinuation("unknown-session", "agent:ghost:explicit:livingbot-missing", 1), undefined);
    assert.equal(store.adoptContinuation("subagent-run", "agent:atlas:subagent:1234", 1), undefined);
    assert.equal(store.adoptContinuation("cron-frame", "cron-slot-v1.e30", 1), undefined);

    const hidden = store.createConversation("private", [bot.id], "后台任务");
    store.put("conversations", { ...hidden, helperFor: bot.id });
    assert.equal(
      store.adoptContinuation("hidden-run", `agent:atlas:explicit:livingbot-${hidden.id}`, 1),
      undefined,
    );

    const archived = store.createBot({ name: "Old", agentId: "old" });
    const archivedConversation = store.privateConversation(archived.id);
    const archivedKey = store.engineSessionKey(archivedConversation.id, archived.id, { allowArchived: true });
    store.put("bots", { ...archived, archivedAt: Date.now() });
    assert.equal(store.adoptContinuation("archived-bot-run", archivedKey, 1), undefined);

    const archivedRoom = store.createConversation("private", [bot.id], "归档会话");
    const archivedRoomKey = store.engineSessionKey(archivedRoom.id, bot.id);
    store.put("conversations", { ...archivedRoom, archivedAt: Date.now() });
    assert.equal(store.adoptContinuation("archived-room-run", archivedRoomKey, 1), undefined);

    const removed = store.createConversation("private", [bot.id], "临时会话");
    const removedKey = store.engineSessionKey(removed.id, bot.id);
    store.deleteConversation(removed.id);
    assert.equal(store.adoptContinuation("removed-room-run", removedKey, 1), undefined);

    // The ordinary private session is still adoptable and no stray task or run was created.
    const adopted = store.adoptContinuation("plain-run", sessionKey, 1);
    assert.ok(adopted);
    assert.equal(store.list<Task>("tasks", -1).filter((task) => task.continuation).length, 1);
  } finally {
    store.close();
  }
});

test("group and shared-group sessions belong to their conversation only at the current epoch", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const group = store.createConversation("group", [bot.id], "项目群");
    const groupKey = store.engineSessionKey(group.id, bot.id);
    const groupRun = store.adoptContinuation("group-run", groupKey, 1);
    assert.ok(groupRun);
    assert.equal(store.get<Task>("tasks", groupRun.taskId)?.conversationId, group.id);
    assert.equal(store.get<Task>("tasks", groupRun.taskId)?.botId, bot.id);

    const sharedConversation = store.createConversation("group", [bot.id], "共享群");
    store.put("conversations", { ...sharedConversation, sharedGroupId: "shared-1" });
    store.put("sharedGroups", {
      id: "shared-1", conversationId: sharedConversation.id, title: "共享群",
      ownerMemberId: "owner", botIds: [bot.id], readFolders: [], contextEpoch: 3,
      createdAt: Date.now(),
    });
    const currentKey = store.engineSessionKey(sharedConversation.id, bot.id);
    const sharedRun = store.adoptContinuation("shared-run", currentKey, 1);
    assert.ok(sharedRun);
    assert.equal(store.get<Task>("tasks", sharedRun.taskId)?.conversationId, sharedConversation.id);

    // Rotating the epoch retires the old session; it must never be revived by a stale frame.
    store.put("sharedGroups", {
      id: "shared-1", conversationId: sharedConversation.id, title: "共享群",
      ownerMemberId: "owner", botIds: [bot.id], readFolders: [], contextEpoch: 4,
      createdAt: Date.now(),
    });
    const freshConversation = store.createConversation("group", [bot.id], "共享群二");
    store.put("conversations", { ...freshConversation, sharedGroupId: "shared-2" });
    store.put("sharedGroups", {
      id: "shared-2", conversationId: freshConversation.id, title: "共享群二",
      ownerMemberId: "owner", botIds: [bot.id], readFolders: [], contextEpoch: 1,
      createdAt: Date.now(),
    });
    const staleKey = `agent:atlas:livingbot:shared:shared-2:${bot.id}:e0`;
    assert.equal(store.adoptContinuation("stale-shared-run", staleKey, 1), undefined);
    const freshKey = store.engineSessionKey(freshConversation.id, bot.id);
    assert.ok(store.adoptContinuation("fresh-shared-run", freshKey, 1));
  } finally {
    store.close();
  }
});

test("replaying one run is idempotent and a second orphan never steals a busy conversation", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const sessionKey = store.engineSessionKey(conversation.id, bot.id);
    const projector = new EngineProjector(store);

    const first = store.adoptContinuation("orphan-one", sessionKey, 1);
    assert.ok(first);
    const replay = store.adoptContinuation("orphan-one", sessionKey, 1);
    assert.equal(replay?.taskId, first.taskId);
    assert.equal(store.list<Task>("tasks", -1).filter((task) => task.continuation).length, 1);

    // A second native run in the same busy conversation keeps its frames retained for later.
    const second = store.adoptContinuation("orphan-two", sessionKey, 1);
    assert.equal(second, undefined);
    projector.frame(1, {
      event: "chat",
      payload: { runId: "orphan-two", sessionKey, state: "final", message: { role: "assistant", content: "迟到的回复" } },
    });
    assert.equal(store.get<Run>("runs", "orphan-two"), undefined);
    assert.equal(store.pendingFrames("orphan-two").length, 1);

    // Once the first turn finishes, the conversation is free for the next orphan.
    projector.frame(1, {
      event: "chat",
      payload: { runId: "orphan-one", sessionKey, state: "final", message: { role: "assistant", content: "先完成" } },
    });
    assert.equal(store.get<Task>("tasks", first.taskId)?.status, "completed");
    const next = store.adoptContinuation("orphan-three", sessionKey, 1);
    assert.ok(next);
    assert.notEqual(next.taskId, first.taskId);
  } finally {
    store.close();
  }
});

test("a scheduled frame is retained, then adopted as its schedule when the binding arrives", async () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const sessionKey = store.engineSessionKey(conversation.id, bot.id);
    let native: NativeRoutine | undefined;
    const provider: RoutineProvider = {
      async list(agentId) { return native?.agentId === agentId ? [native] : []; },
      async create(definition: RoutineDefinition) {
        native ??= { ...definition, id: "native-job", revision: "rev-one", enabled: true };
        return native;
      },
      async get() { return native!; },
      async setEnabled(_id, revision, enabled) {
        native = { ...native!, revision: `${revision}-next`, enabled };
        return native;
      },
      async update(_id, _revision, changes) { return (native = { ...native!, ...changes }) as NativeRoutine; },
      async remove() {},
      async runNow() { return { runId: null }; },
      async history(): Promise<{ entries: RoutineOutcome[]; hasMore: boolean }> { return { entries: [], hasMore: false }; },
    };
    const routines = new Routines(store, provider);
    try {
      const input = {
        id: "routine-one", botId: bot.id, conversationId: conversation.id,
        name: "每日汇总", message: "汇总一下", schedule: { kind: "every" as const, everyMs: 86_400_000 },
      };
      await routines.create(input);
      const nativeJob = await provider.get("native-job");
      (nativeJob as { runningAt?: number }).runningAt = 10;

      // A kernel frame that carries the native scheduled run id is never adopted generically.
      const projector = new EngineProjector(store);
      projector.frame(1, {
        event: "agent",
        payload: { runId: "cron-slot-v1.e30", sessionKey, stream: "lifecycle", data: { phase: "start" } },
      });
      assert.equal(store.get<Run>("runs", "cron-slot-v1.e30"), undefined);
      assert.equal(store.pendingFrames("cron-slot-v1.e30").length, 1);

      // A frame that was adopted as a continuation placeholder before the schedule binding
      // yields its messages and native run to the scheduled occurrence instead of failing.
      const placeholderRun = store.adoptContinuation("scheduled-frame-run", sessionKey, 1);
      assert.ok(placeholderRun);
      const placeholder = store.get<Task>("tasks", placeholderRun.taskId)!;
      store.put<Message>("messages", {
        id: "partial-reply", conversationId: conversation.id, botId: bot.id, role: "assistant",
        taskId: placeholder.id, runId: placeholderRun.id, blocks: [{ id: "t", kind: "text", text: "先写了一半" }],
        final: false, createdAt: Date.now(), updatedAt: Date.now(),
      });

      const scheduled: NativeScheduledRun = {
        trigger: "cron", jobId: "native-job", runId: "scheduled-frame-run",
        sessionId: "native-session", agentId: "atlas", sessionKey,
      };
      const task = await routines.adoptRun(scheduled, 1, () => {});
      assert.ok(task);
      assert.match(task.id, /^scheduled:/);
      assert.equal(task.routine?.jobId, "native-job");
      assert.equal(task.turnSeq, placeholder.turnSeq);
      assert.equal(store.get<Task>("tasks", placeholder.id), undefined);
      assert.equal(store.get<Run>("runs", "scheduled-frame-run")?.taskId, task.id);
      assert.equal(store.get<Message>("messages", "partial-reply")?.taskId, task.id);
      assert.equal((await routines.adoptRun(scheduled, 1, () => {}))?.id, task.id);

      // An ordinary task's native run still cannot be borrowed by a schedule.
      const user = store.beginSubmission({
        submissionId: "user-input", conversationId: conversation.id, botId: bot.id, message: "hi",
      });
      store.acceptSubmission(user.submission.id, "user-native-run", 1);
      await assert.rejects(
        routines.adoptRun({ ...scheduled, runId: "user-native-run" }, 1, () => {}),
        /already owned/,
      );
    } finally {
      routines.detach();
    }
  } finally {
    store.close();
  }
});

test("a restart continuation still rebinds its single interrupted task instead of adopting a new one", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const sessionKey = store.engineSessionKey(conversation.id, bot.id);
    const { task, submission } = store.beginSubmission({
      submissionId: "user-input", conversationId: conversation.id, botId: bot.id, message: "做件事",
    });
    store.acceptSubmission(submission.id, "run-before-restart", 1);
    store.put("runs", { ...store.get<Run>("runs", "run-before-restart")!, state: "running" });
    store.updateTask(task.id, "running");

    const projector = new EngineProjector(store);
    projector.observe({ type: "phase", phase: "starting", generation: 2 });
    assert.equal(store.get<Task>("tasks", task.id)?.status, "interrupted");
    assert.equal(store.get<Run>("runs", "run-before-restart")?.state, "interrupted");

    projector.frame(2, {
      event: "chat",
      payload: {
        runId: "run-after-restart", sessionKey, state: "final",
        message: { role: "assistant", content: "重启后做完了" },
      },
    });
    assert.equal(store.get<Run>("runs", "run-after-restart")?.taskId, task.id);
    assert.equal(store.get<Task>("tasks", task.id)?.status, "completed");
    assert.equal(store.list<Task>("tasks", -1).filter((entry) => entry.continuation).length, 0);
  } finally {
    store.close();
  }
});

test("a historical frame replayed after reconnect is retained, never adopted as new work", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const sessionKey = store.engineSessionKey(conversation.id, bot.id);
    const projector = new EngineProjector(store);
    const { gateway: g } = gateway();
    const interactions = new Interactions(store, g);

    // A reconnect replays old final chat frames from earlier runs under the new generation.
    projector.frame(2, {
      event: "chat",
      payload: {
        runId: "old-reply", sessionKey, state: "final",
        message: { role: "assistant", content: "几小时前的旧回复", timestamp: Date.now() - 2 * 60 * 60_000 },
      },
    });
    assert.equal(store.get<Run>("runs", "old-reply"), undefined);
    assert.equal(store.list<Task>("tasks", -1).filter((task) => task.continuation).length, 0);
    assert.equal(store.messages(conversation.id).length, 0);
    assert.equal(store.pendingFrames("old-reply").length, 1);

    const staleQuestion = { ...questionPayload(sessionKey, "old-question", "q-old"), createdAtMs: Date.now() - 2 * 60 * 60_000 };
    interactions.frame({ event: "question.requested", payload: staleQuestion }, 2);
    assert.equal(store.get<Run>("runs", "old-question"), undefined);
    assert.equal(store.list<Task>("tasks", -1).filter((task) => task.continuation).length, 0);
    assert.equal(store.pendingFrames("old-question").length, 1);

    // A freshly produced frame in the same conversation still adopts, and an old question
    // with no timestamp is not treated as stale.
    projector.frame(2, {
      event: "chat",
      payload: {
        runId: "fresh-reply", sessionKey, state: "final",
        message: { role: "assistant", content: "刚刚的回复", timestamp: Date.now() },
      },
    });
    const freshRun = store.get<Run>("runs", "fresh-reply");
    assert.ok(freshRun);
    assert.equal(store.get<Task>("tasks", freshRun.taskId)?.continuation?.source, "kernel");
  } finally {
    store.close();
  }
});

class QueueKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  maintenance = false;
  sent: Submission[] = [];
  async request<T = unknown>(method: string): Promise<T> {
    return (method === "question.list" ? { questions: [] } : []) as T;
  }
  async send(input: Submission): Promise<Acceptance> {
    this.sent.push(input);
    return { runId: input.idempotencyKey, status: "started" };
  }
  async recoverHistory(): Promise<HistoryPage> { return { messages: [] }; }
  async abort(): Promise<unknown> { return {}; }
}

test("a new user message queues behind a native continuation and cannot steer into it", async () => {
  const store = new WorkbenchStore(":memory:");
  const kernel = new QueueKernel();
  const service = new WorkbenchService(store, kernel);
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const sessionKey = store.engineSessionKey(conversation.id, bot.id);
    assert.ok(store.adoptContinuation("resume-busy", sessionKey, 1));

    const queued = await service.submitFromUser({
      submissionId: "later", conversationId: conversation.id, botId: bot.id, message: "顺便问一句",
    });
    assert.equal(queued.queued, true);
    assert.equal(kernel.sent.length, 0);

    const sent = await service.sendQueuedNow(conversation.id, "later");
    assert.deepEqual(sent, { sent: false, reason: "busy" });
    assert.equal(kernel.sent.length, 0);
  } finally {
    service.detach();
    store.close();
  }
});
