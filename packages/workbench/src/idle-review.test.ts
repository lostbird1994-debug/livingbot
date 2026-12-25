import assert from "node:assert/strict";
import test from "node:test";
import type { Message, Run, StoredFeedback, Task, ToolUsageRecord } from "./contracts.ts";
import {
  IdleReview,
  buildIdleReviewEvidence,
  idleReviewGuidance,
  idleReviewInstructions,
  readIdleReviewSettings,
} from "./idle-review.ts";
import type { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";
import { SUPER_ADMIN_AGENT_ID } from "./system-policy.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const admin = store.createBot({
    name: "超级管理员",
    agentId: SUPER_ADMIN_AGENT_ID,
  });
  const adminConversation = store.privateConversation(admin.id);
  return { store, bot, conversation, admin, adminConversation };
}

function say(
  store: WorkbenchStore,
  conversationId: string,
  id: string,
  role: "user" | "assistant",
  text: string,
  createdAt: number,
  extra: Partial<Message> = {},
) {
  const message: Message = {
    id,
    conversationId,
    botId: role === "assistant" ? "bot" : undefined,
    role,
    blocks: [{ id: `b-${id}`, kind: "text", text }],
    final: role === "assistant",
    createdAt,
    updatedAt: createdAt,
    ...extra,
  };
  store.put("messages", message);
  return message;
}

function failedTask(
  f: ReturnType<typeof fixture>,
  id = "task-failed",
  overrides: Partial<Task> = {},
): Task {
  const task: Task = {
    id,
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: "导出月报",
    status: "failed",
    createdAt: NOW - 3600_000,
    updatedAt: NOW - 3000_000,
    ...overrides,
  };
  f.store.put("tasks", task);
  return task;
}

function putRun(store: WorkbenchStore, taskId: string, id = "run-1") {
  const run: Run = {
    id,
    taskId,
    sessionKey: "agent:atlas:explicit:livingbot-test",
    generation: 1,
    state: "failed",
    lastSequence: 1,
    createdAt: NOW - 3600_000,
    endedAt: NOW - 3000_000,
  };
  store.put("runs", run);
  return run;
}

function putTool(
  store: WorkbenchStore,
  id: string,
  runId: string,
  input: Partial<ToolUsageRecord>,
) {
  const record: ToolUsageRecord = {
    id: `tool-usage:${id}`,
    toolCallId: id,
    toolName: "exec",
    agentId: "atlas",
    runId,
    durationMs: 1200,
    at: NOW - 3300_000,
    recordedAt: NOW - 3300_000,
    ...input,
  };
  store.put("toolUsage", record);
}

function fakeService(store: WorkbenchStore) {
  const calls = { submit: [] as unknown[], cancel: [] as string[] };
  const service = {
    store,
    async submit(input: {
      submissionId: string;
      conversationId: string;
      botId: string;
      message: string;
      idleReviewId?: string;
    }): Promise<Task> {
      calls.submit.push(input);
      const task: Task = {
        id: `task-${calls.submit.length}`,
        botId: input.botId,
        conversationId: input.conversationId,
        reportConversationId: input.conversationId,
        title: "空闲复盘",
        status: "queued",
        createdAt: NOW,
        updatedAt: NOW,
        ...(input.idleReviewId ? { idleReview: { reviewId: input.idleReviewId } } : {}),
      };
      store.put("tasks", task);
      return task;
    },
    async cancel(taskId: string): Promise<Task> {
      calls.cancel.push(taskId);
      const task = store.get<Task>("tasks", taskId)!;
      const next = { ...task, status: "cancelled" as const, updatedAt: NOW };
      store.put("tasks", next);
      return next;
    },
  };
  return { service: service as unknown as WorkbenchService, calls };
}

test("evidence pack collects failed tasks with tool errors, feedback and fingerprints", () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "请导出月报", NOW - 50 * MINUTE);
  const task = failedTask(f);
  putRun(f.store, task.id);
  putTool(f.store, "1", "run-1", {
    durationMs: 5000,
    error: "timeout",
    input: 'path="C:/notes/月报.xlsx"',
  });
  putTool(f.store, "2", "run-1", { toolName: "read", durationMs: 200 });
  say(f.store, f.conversation.id, "reply-1", "assistant", "导表脚本报错，未完成", NOW - 3100_000, {
    taskId: task.id,
  });
  const feedback: StoredFeedback = {
    id: "fb-1",
    conversationId: f.conversation.id,
    messageId: "reply-1",
    sentiment: "down",
    reasons: ["wrong_context"],
    note: "不对",
    createdAt: NOW - 3000_000,
    updatedAt: NOW - 3000_000,
  };
  f.store.put("feedback", feedback);
  // A task of the super admin and a previous idle review never enter the candidates.
  failedTask(f, "admin-task", {
    botId: f.admin.id,
    conversationId: f.adminConversation.id,
  });
  failedTask(f, "idle-task", {
    idleReview: { reviewId: "r1" },
    botId: f.admin.id,
    conversationId: f.adminConversation.id,
  });
  const evidence = buildIdleReviewEvidence(f.store, { now: NOW, adminBotId: f.admin.id });
  assert.equal(evidence.candidates.length, 1);
  const candidate = evidence.candidates[0]!;
  assert.equal(candidate.taskId, task.id);
  assert.equal(candidate.bot.name, "Atlas");
  assert.deepEqual(candidate.signals.includes("failed"), true);
  assert.deepEqual(candidate.signals.includes("tool_errors"), true);
  assert.deepEqual(candidate.signals.includes("negative_feedback"), true);
  assert.equal(candidate.negativeFeedback.length, 1);
  assert.equal(candidate.toolSummary.errors, 1);
  assert.equal(candidate.toolSummary.calls, 2);
  assert.deepEqual(
    candidate.toolSummary.recentErrors.map(({ toolName, error, input }) => ({
      toolName,
      error,
      input,
    })),
    [{ toolName: "exec", error: "timeout", input: 'path="C:/notes/月报.xlsx"' }],
  );
  assert.equal(candidate.error, undefined);
  f.store.close();
});

test("guidance is only attached to an idle review run and carries its evidence", () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "请导出月报", NOW - 50 * MINUTE);
  const task = failedTask(f);
  putRun(f.store, task.id);
  const evidence = buildIdleReviewEvidence(f.store, { now: NOW, adminBotId: f.admin.id });
  f.store.put("idleReviews", {
    id: "review-1",
    createdAt: NOW,
    windowStart: NOW - 86_400_000,
    windowEnd: NOW,
    candidateCount: evidence.candidates.length,
    evidence,
  });
  assert.equal(idleReviewGuidance(f.store, "run-1"), undefined);
  const reviewTask: Task = {
    id: "review-task",
    botId: f.admin.id,
    conversationId: f.adminConversation.id,
    reportConversationId: f.adminConversation.id,
    title: "空闲复盘",
    status: "running",
    createdAt: NOW,
    updatedAt: NOW,
    idleReview: { reviewId: "review-1" },
  };
  f.store.put("tasks", reviewTask);
  f.store.put<Run>("runs", {
    id: "review-run",
    taskId: reviewTask.id,
    sessionKey: "agent:system-super-admin:explicit:livingbot-x",
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: NOW,
  });
  const guide = idleReviewGuidance(f.store, "review-run");
  assert.ok(guide);
  assert.match(guide!, /空闲复盘/);
  assert.match(guide!, /<<<IDLE_REVIEW_EVIDENCE>>>/);
  assert.match(guide!, /task-failed/);
  assert.match(guide!, /改完必须报告/);
  assert.match(guide!, /大白话/);
  assert.match(guide!, /还没生效的部分/);
  assert.match(guide!, /重装\/升级可能覆盖/);
  f.store.close();
});

test("settings copy exposes the trigger message, rules and evidence note", () => {
  const instructions = idleReviewInstructions();
  assert.match(instructions, /空闲复盘：系统现在空闲/);
  assert.match(instructions, /改完必须报告/);
  assert.match(instructions, /最近 24 小时的运行证据/);
});

test("settings copy exposes the trigger message, rules and evidence note", () => {
  const instructions = idleReviewInstructions();
  assert.match(instructions, /空闲复盘：系统现在空闲/);
  assert.match(instructions, /改完必须报告/);
  assert.match(instructions, /最近 24 小时的运行证据/);
});

test("idle review waits for 15 quiet minutes and triggers once per day", async () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "请导出月报", NOW - 40 * MINUTE);
  const task = failedTask(f);
  putRun(f.store, task.id);
  const { service, calls } = fakeService(f.store);
  const review = new IdleReview({ service, store: f.store, now: () => NOW });
  assert.equal(await review.tick(), "triggered");
  assert.equal(calls.submit.length, 1);
  const settings = readIdleReviewSettings(f.store);
  assert.equal(settings.lastRunAt, NOW);
  assert.equal(settings.currentTaskId, "task-1");
  const submitted = calls.submit[0] as { hiddenInput?: boolean; idleReviewId?: string };
  assert.equal(submitted.hiddenInput, true);
  assert.ok(submitted.idleReviewId);
  const stored = f.store.get<{ taskId?: string }>("idleReviews", submitted.idleReviewId!);
  assert.equal(stored?.taskId, "task-1");

  // While it runs nothing else starts.
  assert.equal(await review.tick(), "running");

  // Mark it finished: the same day another round is not allowed.
  const current = f.store.get<Task>("tasks", "task-1")!;
  f.store.put("tasks", { ...current, status: "completed" });
  assert.equal(await review.tick(), "skipped");
  assert.equal(calls.submit.length, 1);
  f.store.close();
});

test("idle review stays off while a user message is recent or the switch is off", async () => {
  const f = fixture();
  const recent = NOW - 5 * MINUTE;
  say(f.store, f.conversation.id, "q1", "user", "刚说的话", recent);
  failedTask(f, "task-1", { createdAt: NOW - 3600_000, updatedAt: NOW - 3000_000 });
  const { service, calls } = fakeService(f.store);
  const review = new IdleReview({ service, store: f.store, now: () => NOW });
  assert.equal(await review.tick(), "skipped");
  assert.equal(calls.submit.length, 0);

  // After the threshold passes but the switch is off it still stays quiet.
  review.save({ enabled: false });
  const later = new IdleReview({
    service,
    store: f.store,
    now: () => NOW + 30 * MINUTE,
  });
  assert.equal(await later.tick(), "skipped");
  assert.equal(calls.submit.length, 0);
  f.store.close();
});

test("a user returning cancels the running review and clears the active round", async () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "请导出月报", NOW - 40 * MINUTE);
  const task = failedTask(f);
  putRun(f.store, task.id);
  const { service, calls } = fakeService(f.store);
  const review = new IdleReview({ service, store: f.store, now: () => NOW });
  assert.equal(await review.tick(), "triggered");
  // The user types again while the super admin is reviewing.
  say(f.store, f.conversation.id, "q2", "user", "我回来了", NOW + MINUTE);
  const clock = { value: NOW + 2 * MINUTE };
  const later = new IdleReview({ service, store: f.store, now: () => clock.value });
  assert.equal(await later.tick(), "abandoned");
  assert.deepEqual(calls.cancel, ["task-1"]);
  const settings = readIdleReviewSettings(f.store);
  assert.equal(settings.currentTaskId, undefined);
  assert.equal(settings.lastAbandonedAt, clock.value);
  f.store.close();
});
