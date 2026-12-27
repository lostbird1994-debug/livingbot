import assert from "node:assert/strict";
import test from "node:test";
import type { Message, Run, StoredFeedback, Task, ToolUsageRecord } from "./contracts.ts";
import {
  FEEDBACK_REVIEW_TRIGGER_MESSAGE,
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

test("settings copy exposes both triggers, the rules and the evidence note", () => {
  const instructions = idleReviewInstructions();
  assert.match(instructions, /空闲复盘：系统现在空闲/);
  assert.match(instructions, /反馈复盘：用户刚刚给一条 Bot 回复点了踩/);
  assert.match(instructions, /改完必须报告/);
  assert.match(instructions, /最近 24 小时的运行证据/);
  assert.match(instructions, /多轮对话记录/);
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

test("runNow starts a review on demand even after today's round and refuses while one runs", async () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "请导出月报", NOW - 40 * MINUTE);
  const task = failedTask(f);
  putRun(f.store, task.id);
  const { service, calls } = fakeService(f.store);
  const review = new IdleReview({ service, store: f.store, now: () => NOW });
  assert.equal(await review.tick(), "triggered");
  assert.equal(calls.submit.length, 1);

  // The first round is still active: a manual run reports it instead of stacking another.
  assert.equal(await review.runNow(), "running");
  assert.equal(calls.submit.length, 1);

  // The round finished; a second manual run the same day is allowed.
  const first = f.store.get<Task>("tasks", "task-1")!;
  f.store.put("tasks", { ...first, status: "completed" });
  failedTask(f, "task-2");
  assert.equal(await review.runNow(), "triggered");
  assert.equal(calls.submit.length, 2);
  const settings = readIdleReviewSettings(f.store);
  assert.equal(settings.currentTaskId, "task-2");
  assert.equal(settings.lastRunAt, NOW);
  f.store.close();
});

test("runNow reports empty when there is nothing to review or no super admin", async () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "你好", NOW - 60_000);
  const { service, calls } = fakeService(f.store);
  const review = new IdleReview({ service, store: f.store, now: () => NOW });
  assert.equal(await review.runNow(), "empty");
  assert.equal(calls.submit.length, 0);

  const bare = new WorkbenchStore(":memory:");
  bare.createBot({ name: "Atlas", agentId: "atlas" });
  const withoutAdmin = new IdleReview({
    service: fakeService(bare).service,
    store: bare,
    now: () => NOW,
  });
  assert.equal(await withoutAdmin.runNow(), "empty");
  bare.close();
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

test("evidence pack carries the whole multi-turn transcript and puts the downvoted talk first", () => {
  const f = fixture();
  const conversationId = f.conversation.id;
  // A three-round conversation where the reader finally thumbs down the last reply.
  say(f.store, conversationId, "q1", "user", "帮我看下这个月的发票", NOW - 40 * MINUTE);
  f.store.put("tasks", {
    id: "task-1",
    botId: f.bot.id,
    conversationId,
    reportConversationId: conversationId,
    title: "看发票",
    status: "completed",
    createdAt: NOW - 39 * MINUTE,
    updatedAt: NOW - 38 * MINUTE,
  });
  say(f.store, conversationId, "a1", "assistant", "第一轮回答：列出三张发票", NOW - 38 * MINUTE, {
    taskId: "task-1",
  });
  say(f.store, conversationId, "q2", "user", "不对，我要的是按月份汇总", NOW - 30 * MINUTE);
  f.store.put("tasks", {
    id: "task-2",
    botId: f.bot.id,
    conversationId,
    reportConversationId: conversationId,
    title: "按月份汇总",
    status: "completed",
    createdAt: NOW - 29 * MINUTE,
    updatedAt: NOW - 28 * MINUTE,
  });
  say(f.store, conversationId, "a2", "assistant", "第二轮回答：还是逐条列出，没有汇总", NOW - 28 * MINUTE, {
    taskId: "task-2",
    botId: f.bot.id,
  });
  const feedback: StoredFeedback = {
    id: "feedback:a2",
    conversationId,
    messageId: "a2",
    sentiment: "down",
    reasons: ["misunderstood_question"],
    note: "说了要按月份汇总",
    createdAt: NOW - 27 * MINUTE,
    updatedAt: NOW - 27 * MINUTE,
  };
  f.store.put("feedback", feedback);
  // A louder failure in another conversation must not push the focused talk off the top.
  const otherBot = f.store.createBot({ name: "Atlas Two", agentId: "atlas-two" });
  const otherConversation = f.store.privateConversation(otherBot.id);
  f.store.put("tasks", {
    id: "task-other",
    botId: otherBot.id,
    conversationId: otherConversation.id,
    reportConversationId: otherConversation.id,
    title: "别的任务",
    status: "failed",
    error: "boom",
    createdAt: NOW - 3600_000,
    updatedAt: NOW - 60_000,
  });

  const evidence = buildIdleReviewEvidence(f.store, {
    now: NOW,
    adminBotId: f.admin.id,
    focus: {
      conversationId,
      messageId: "a2",
      reasons: ["misunderstood_question"],
      note: "说了要按月份汇总",
      at: feedback.updatedAt,
    },
  });
  assert.equal(evidence.focus?.kind, "feedback");
  assert.equal(evidence.focus?.messageId, "a2");
  assert.equal(evidence.focus?.botName, "Atlas");
  assert.deepEqual(evidence.focus?.reasons, ["misunderstood_question"]);
  assert.equal(evidence.focus?.note, "说了要按月份汇总");
  assert.equal(evidence.candidates[0]?.conversationId, conversationId);
  const focused = evidence.candidates[0]!;
  assert.ok(focused.signals.includes("feedback_focus"));
  assert.deepEqual(
    focused.transcript?.map((turn) => [turn.role, turn.text, turn.downvoted ?? false]),
    [
      ["user", "帮我看下这个月的发票", false],
      ["bot", "第一轮回答：列出三张发票", false],
      ["user", "不对，我要的是按月份汇总", false],
      ["bot", "第二轮回答：还是逐条列出，没有汇总", true],
    ],
  );
  assert.equal(focused.negativeFeedback[0]?.messageId, "a2");
  f.store.close();
});

test("a down vote triggers a review immediately and carries the multi-turn context", async () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "这周的报销怎么还没出", NOW - 3 * MINUTE);
  f.store.put("tasks", {
    id: "task-1",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: "报销进度",
    status: "completed",
    createdAt: NOW - 3 * MINUTE,
    updatedAt: NOW - 2 * MINUTE,
  });
  say(f.store, f.conversation.id, "a1", "assistant", "已经提交了，等财务审核", NOW - 2 * MINUTE, {
    taskId: "task-1",
  });
  say(f.store, f.conversation.id, "q2", "user", "我说的是上周那笔差旅", NOW - 90_000);
  f.store.put("tasks", {
    id: "task-2",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: "差旅报销",
    status: "completed",
    createdAt: NOW - 90_000,
    updatedAt: NOW - 60_000,
  });
  say(f.store, f.conversation.id, "a2", "assistant", "上周差旅还没交发票", NOW - 60_000, {
    taskId: "task-2",
  });
  f.store.put("messages", {
    id: "a2",
    conversationId: f.conversation.id,
    botId: f.bot.id,
    role: "assistant",
    taskId: "task-2",
    blocks: [{ id: "b-a2", kind: "text", text: "上周差旅还没交发票" }],
    final: true,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
  });
  const feedback: StoredFeedback = {
    id: "feedback:a2",
    conversationId: f.conversation.id,
    messageId: "a2",
    sentiment: "down",
    reasons: ["forgot", "vague_answer"],
    note: "它忘了前面说的是差旅",
    createdAt: NOW,
    updatedAt: NOW,
  };
  f.store.put("feedback", feedback);
  const { service, calls } = fakeService(f.store);
  const review = new IdleReview({ service, store: f.store, now: () => NOW });
  // The user just spoke a minute ago and an idle round already ran today: still immediate.
  review.save({ enabled: true });
  assert.equal(await review.feedbackDown(feedback), "triggered");
  assert.equal(calls.submit.length, 1);
  const submitted = calls.submit[0] as {
    message?: string;
    hiddenInput?: boolean;
    idleReviewId?: string;
    queueMode?: string;
  };
  assert.equal(submitted.message, FEEDBACK_REVIEW_TRIGGER_MESSAGE);
  assert.equal(submitted.hiddenInput, true);
  assert.equal(submitted.queueMode, "followup");
  assert.ok(submitted.idleReviewId);
  const record = f.store.get<{
    id: string;
    taskId?: string;
    trigger?: { kind: string; messageId: string; feedbackAt: number };
    evidence: { focus?: { messageId: string }; candidates: { transcript?: unknown[] }[] };
  }>("idleReviews", submitted.idleReviewId!);
  assert.equal(record?.taskId, "task-1");
  assert.equal(record?.trigger?.kind, "feedback");
  assert.equal(record?.trigger?.messageId, "a2");
  assert.equal(record?.trigger?.feedbackAt, NOW);
  assert.equal(record?.evidence.focus?.messageId, "a2");
  assert.equal(record?.evidence.candidates[0]?.transcript?.length, 4);
  const settings = readIdleReviewSettings(f.store);
  assert.equal(settings.lastRunAt, NOW);
  assert.equal(settings.currentTaskId, "task-1");

  // Clicking down again on the same reply does not start another round.
  assert.equal(await review.feedbackDown(feedback), "skipped");
  assert.equal(calls.submit.length, 1);
  f.store.close();
});

test("feedback reviews wait for the switch and skip the super admin's own replies", async () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "你好", NOW - 60_000);
  f.store.put("tasks", {
    id: "task-1",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: "打招呼",
    status: "completed",
    createdAt: NOW - 60_000,
    updatedAt: NOW - 30_000,
  });
  say(f.store, f.conversation.id, "a1", "assistant", "你好呀", NOW - 30_000, { taskId: "task-1" });
  const feedback: StoredFeedback = {
    id: "feedback:a1",
    conversationId: f.conversation.id,
    messageId: "a1",
    sentiment: "down",
    reasons: ["other"],
    createdAt: NOW,
    updatedAt: NOW,
  };
  f.store.put("feedback", feedback);
  const { service, calls } = fakeService(f.store);
  const review = new IdleReview({ service, store: f.store, now: () => NOW });
  review.save({ enabled: false });
  assert.equal(await review.feedbackDown(feedback), "skipped");
  assert.equal(calls.submit.length, 0);

  const enabled = new IdleReview({ service, store: f.store, now: () => NOW });
  enabled.save({ enabled: true });
  // A down vote on the super admin's own reply never starts a review of itself.
  say(f.store, f.adminConversation.id, "admin-reply", "assistant", "这是超管的回复", NOW - 30_000, {
    botId: f.admin.id,
  });
  assert.equal(
    await enabled.feedbackDown({
      ...feedback,
      id: "feedback:admin-reply",
      conversationId: f.adminConversation.id,
      messageId: "admin-reply",
    }),
    "skipped",
  );
  assert.equal(calls.submit.length, 0);
  f.store.close();
});

test("a feedback review keeps running when the user returns and its guidance explains the trigger", async () => {
  const f = fixture();
  say(f.store, f.conversation.id, "q1", "user", "帮我导出月报", NOW - 5 * MINUTE);
  f.store.put("tasks", {
    id: "task-1",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: "导出月报",
    status: "completed",
    createdAt: NOW - 5 * MINUTE,
    updatedAt: NOW - 4 * MINUTE,
  });
  say(f.store, f.conversation.id, "a1", "assistant", "导出失败了", NOW - 4 * MINUTE, {
    taskId: "task-1",
  });
  const feedback: StoredFeedback = {
    id: "feedback:a1",
    conversationId: f.conversation.id,
    messageId: "a1",
    sentiment: "down",
    reasons: ["wrong_context"],
    createdAt: NOW,
    updatedAt: NOW,
  };
  f.store.put("feedback", feedback);
  const { service, calls } = fakeService(f.store);
  const review = new IdleReview({ service, store: f.store, now: () => NOW });
  assert.equal(await review.feedbackDown(feedback), "triggered");
  f.store.put<Run>("runs", {
    id: "review-run",
    taskId: "task-1",
    sessionKey: "agent:system-super-admin:explicit:livingbot-x",
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: NOW,
  });
  const guide = idleReviewGuidance(f.store, "review-run");
  assert.ok(guide);
  assert.match(guide!, /用户点踩/);
  assert.match(guide!, /transcript/);
  assert.match(guide!, /帮我导出月报/);
  assert.match(guide!, /导出失败了/);
  assert.match(guide!, /downvoted/);
  // The user speaks again: a review the user asked for is not abandoned.
  say(f.store, f.conversation.id, "q2", "user", "我又来了", NOW + MINUTE);
  const later = new IdleReview({ service, store: f.store, now: () => NOW + 2 * MINUTE });
  assert.equal(await later.tick(), "running");
  assert.deepEqual(calls.cancel, []);
  f.store.close();
});
