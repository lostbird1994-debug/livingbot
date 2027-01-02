import assert from "node:assert/strict";
import test from "node:test";
import type { Bot, Conversation, Message, Run, Task } from "../../../packages/workbench/src/contracts.ts";
import { IDLE_REVIEW_LABEL } from "../../../packages/workbench/src/idle-review.ts";
import type { Routine } from "../../../packages/workbench/src/routines.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { describeRunActivity } from "./run-activity.ts";

const NOW = 1_800_000_000_000;

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  return { store, bot, conversation };
}

function putTask(store: WorkbenchStore, overrides: Partial<Task> & { id: string }): Task {
  const task: Task = {
    botId: "",
    conversationId: "",
    reportConversationId: "",
    title: "整理月报",
    status: "completed",
    createdAt: NOW - 60_000,
    updatedAt: NOW - 30_000,
    ...overrides,
  };
  store.put("tasks", task);
  return task;
}

function putRun(store: WorkbenchStore, id: string, taskId: string, overrides: Partial<Run> = {}): Run {
  const run: Run = {
    id,
    taskId,
    sessionKey: "agent:atlas:explicit:livingbot-test",
    generation: 1,
    state: "completed",
    lastSequence: 1,
    createdAt: NOW - 90_000,
    endedAt: NOW - 45_000,
    ...overrides,
  };
  store.put("runs", run);
  return run;
}

function message(input: Omit<Message, "updatedAt">): Message {
  return { ...input, updatedAt: input.createdAt };
}

test("run activity reports timing, routine origin, reply excerpt, artifacts and retryability", () => {
  const f = fixture();
  f.store.put<Routine>("routines", {
    id: "routine-1",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    name: "每日复盘",
    message: "复盘今天",
    schedule: { kind: "cron", expr: "0 9 * * *", tz: "Asia/Shanghai" },
    state: "ready",
    enabled: true,
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 86_400_000,
  });
  const task = putTask(f.store, {
    id: "task-1",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    status: "failed",
    error: "模型返回了错误",
    routine: {
      id: "routine-1",
      jobId: "job-1",
      sessionId: "session-1",
      occurrenceId: "occurrence-1",
      runId: "run-1",
    },
  });
  putRun(f.store, "run-1", task.id, { state: "failed" });
  f.store.put("messages", message({
    id: "q1",
    conversationId: f.conversation.id,
    role: "user",
    taskId: task.id,
    blocks: [{ id: "b-q1", kind: "text", text: "复盘今天" }],
    final: true,
    createdAt: NOW - 90_000,
  }));
  f.store.put("messages", message({
    id: "a1",
    conversationId: f.conversation.id,
    botId: f.bot.id,
    role: "assistant",
    taskId: task.id,
    blocks: [
      { id: "b-a1", kind: "text", text: "  今天\n完成了三件事， 月报已导出  " },
      { id: "b-f1", kind: "file", artifactId: "art-1", name: "月报.xlsx", mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
      { id: "b-f2", kind: "file", artifactId: "art-2", name: "月报.xlsx", mediaType: "application/vnd.ms-excel" },
      { id: "b-f3", kind: "file", artifactId: "art-3", name: "明细.csv", mediaType: "text/csv" },
    ],
    final: true,
    createdAt: NOW - 60_000,
  }));
  // A retried-away reply never becomes the excerpt.
  f.store.put("messages", message({
    id: "a-removed",
    conversationId: f.conversation.id,
    botId: f.bot.id,
    role: "assistant",
    taskId: task.id,
    blocks: [{ id: "b-removed", kind: "text", text: "已经作废的回复" }],
    final: true,
    removedAt: NOW - 50_000,
    createdAt: NOW - 55_000,
  }));
  const meta = describeRunActivity({
    store: f.store,
    runs: [f.store.get<Run>("runs", "run-1")!],
    tasks: [task],
    bots: [f.bot],
  })["run-1"]!;
  assert.equal(meta.startedAt, NOW - 90_000);
  assert.equal(meta.completedAt, NOW - 45_000);
  assert.equal(meta.origin, "routine");
  assert.equal(meta.routineName, "每日复盘");
  assert.equal(meta.summary, "今天 完成了三件事， 月报已导出");
  assert.deepEqual(meta.artifacts, ["月报.xlsx", "明细.csv"]);
  assert.equal(meta.error, "模型返回了错误");
  assert.equal(meta.retryable, true);
  assert.equal(meta.usage, undefined);
  f.store.close();
});

test("long replies are clipped to one line and finished times fall back to the task", () => {
  const f = fixture();
  const task = putTask(f.store, {
    id: "task-1",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    status: "cancelled",
  });
  putRun(f.store, "run-1", task.id, { state: "cancelled", endedAt: undefined });
  f.store.put("messages", message({
    id: "a1",
    conversationId: f.conversation.id,
    botId: f.bot.id,
    role: "assistant",
    taskId: task.id,
    blocks: [{ id: "b-a1", kind: "text", text: "很长的回复".repeat(60) }],
    final: true,
    createdAt: NOW - 60_000,
  }));
  const meta = describeRunActivity({
    store: f.store,
    runs: [f.store.get<Run>("runs", "run-1")!],
    tasks: [task],
    bots: [f.bot],
  })["run-1"]!;
  assert.equal(meta.completedAt, task.updatedAt);
  assert.equal(meta.summary?.length, 140);
  assert.ok(meta.summary?.endsWith("…"));
  assert.equal(meta.retryable, undefined);
  f.store.close();
});

test("waiting runs have no finish time and only queued work is retryable on failures", () => {
  const f = fixture();
  const waiting = putTask(f.store, {
    id: "task-waiting",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    status: "waiting",
  });
  putRun(f.store, "run-waiting", waiting.id, { state: "waiting", endedAt: undefined });
  const group = f.store.createConversation("group", [f.bot.id], "项目群");
  const failed = putTask(f.store, {
    id: "task-group",
    botId: f.bot.id,
    conversationId: group.id,
    reportConversationId: group.id,
    status: "failed",
    error: "出错了",
  });
  putRun(f.store, "run-group", failed.id, { state: "failed" });
  f.store.put("messages", message({
    id: "q-group",
    conversationId: group.id,
    role: "user",
    taskId: failed.id,
    blocks: [{ id: "b-q", kind: "text", text: "在群里跑一下" }],
    final: true,
    createdAt: NOW - 80_000,
  }));
  const result = describeRunActivity({
    store: f.store,
    runs: [
      f.store.get<Run>("runs", "run-waiting")!,
      f.store.get<Run>("runs", "run-group")!,
    ],
    tasks: [waiting, failed],
    bots: [f.bot],
  });
  assert.equal(result["run-waiting"]?.completedAt, undefined);
  assert.equal(result["run-waiting"]?.origin, "manual");
  assert.equal(result["run-group"]?.error, "出错了");
  assert.equal(result["run-group"]?.retryable, undefined, "group tasks are retried in chat");
  f.store.close();
});

test("idle review and delegations carry their own origin labels", () => {
  const f = fixture();
  const admin = f.store.createBot({ name: "超级管理员", agentId: "system-super-admin" });
  const adminConversation = f.store.privateConversation(admin.id);
  const review = putTask(f.store, {
    id: "task-review",
    botId: admin.id,
    conversationId: adminConversation.id,
    reportConversationId: adminConversation.id,
    title: "空闲复盘",
    status: "running",
    idleReview: { reviewId: "review-1" },
  });
  putRun(f.store, "run-review", review.id, { state: "running", endedAt: undefined });
  const delegated = putTask(f.store, {
    id: "task-delegated",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: "子任务",
    delegation: {
      executor: "atlas-2",
      sessionKey: "agent:atlas-2:explicit:livingbot-x",
      parentRunId: "run-parent",
      toolCallId: "call-1",
    },
  });
  putRun(f.store, "run-delegated", delegated.id, { state: "completed" });
  const result = describeRunActivity({
    store: f.store,
    runs: [
      f.store.get<Run>("runs", "run-review")!,
      f.store.get<Run>("runs", "run-delegated")!,
    ],
    tasks: [review, delegated],
    bots: [admin, f.bot],
  });
  assert.equal(result["run-review"]?.origin, "idle_review");
  assert.equal(result["run-review"]?.routineName, IDLE_REVIEW_LABEL);
  assert.equal(result["run-delegated"]?.origin, "delegation");
  assert.equal(result["run-delegated"]?.routineName, undefined);
  f.store.close();
});

test("first-class background runs are distinct from both chat and delegated child work", () => {
  const f = fixture();
  const background = putTask(f.store, {
    id: "background-1", botId: f.bot.id, conversationId: "execution", reportConversationId: f.conversation.id,
    backgroundTask: { originConversationId: f.conversation.id, source: "bot" },
  });
  const delegated = putTask(f.store, { id: "helper-1", botId: f.bot.id, conversationId: "execution", reportConversationId: f.conversation.id,
    delegation: { executor: "subagent", sessionKey: "helper", parentRunId: "parent", toolCallId: "call" } });
  const meta = describeRunActivity({ store: f.store,
    runs: [putRun(f.store, "run-background", background.id), putRun(f.store, "run-helper", delegated.id)],
    tasks: [background, delegated], bots: [f.bot] });
  assert.equal(meta["run-background"]?.origin, "background");
  assert.equal(meta["run-helper"]?.origin, "delegation");
  f.store.close();
});
