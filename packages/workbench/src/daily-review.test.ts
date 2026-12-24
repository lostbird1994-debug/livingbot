import assert from "node:assert/strict";
import test from "node:test";
import type { Message, Run, Task } from "./contracts.ts";
import {
  advanceDailyReviewCursor,
  buildDailyReviewBatch,
  DAILY_REVIEW_CRON,
  DAILY_REVIEW_KIND,
  DAILY_REVIEW_NAME,
  DAILY_REVIEW_PROMPT,
  dailyReviewCursorId,
  dailyReviewGuidance,
  dailyReviewRoutineId,
  readDailyReviewCursor,
} from "./daily-review.ts";
import type { Routine } from "./routines.ts";
import { WorkbenchStore } from "./store.ts";

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const routine: Routine = {
    id: dailyReviewRoutineId(bot.id),
    botId: bot.id,
    conversationId: conversation.id,
    name: DAILY_REVIEW_NAME,
    message: DAILY_REVIEW_PROMPT,
    schedule: { kind: "cron", expr: DAILY_REVIEW_CRON, tz: "Asia/Shanghai" },
    builtinKind: DAILY_REVIEW_KIND,
    state: "ready",
    enabled: true,
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  store.put("routines", routine);
  return { store, bot, conversation, routine };
}

function say(
  f: { store: WorkbenchStore; conversation: { id: string }; bot: { id: string } },
  id: string,
  role: "user" | "assistant",
  text: string,
  createdAt: number,
  extra: Partial<Message> = {},
) {
  const message: Message = {
    id,
    conversationId: f.conversation.id,
    botId: f.bot.id,
    role,
    blocks: [{ id: `block-${id}`, kind: "text", text }],
    final: role === "assistant",
    createdAt,
    updatedAt: createdAt,
    ...extra,
  };
  f.store.put("messages", message);
  return message;
}

function withRun(store: WorkbenchStore, task: Task) {
  store.put("tasks", task);
  store.put<Run>("runs", {
    id: "run-one",
    taskId: task.id,
    sessionKey: "agent:atlas:explicit:livingbot-test",
    generation: 1,
    state: "running",
    lastSequence: -1,
    createdAt: 1,
  });
  return task;
}

function reviewTask(f: ReturnType<typeof fixture>, batch: Task["dailyReview"]): Task {
  const task: Task = {
    id: "scheduled-one",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: DAILY_REVIEW_NAME,
    status: "running",
    createdAt: 2_000,
    updatedAt: 2_000,
    dailyReview: batch,
  };
  return withRun(f.store, task);
}

test("a batch starts after the last reviewed message and ends at the newest one", () => {
  const f = fixture();
  say(f, "m1", "user", "first", 2_000);
  say(f, "m2", "assistant", "answer", 2_100);
  say(f, "m3", "user", "second", 3_000);
  f.store.put("settings", {
    id: dailyReviewCursorId(f.bot.id),
    at: 2_100,
    messageId: "m2",
    updatedAt: 1,
  });
  const batch = buildDailyReviewBatch(f.store, f.routine);
  assert.deepEqual(batch.messageIds, ["m3"]);
  assert.deepEqual(batch.from, { at: 2_100, id: "m2" });
  assert.deepEqual(batch.to, { at: 3_000, id: "m3" });
  assert.equal(batch.truncated, false);
  f.store.close();
});

test("the first review covers its creation day instead of the beginning of history", () => {
  const f = fixture();
  const createdAt = Date.now();
  const day = new Date(createdAt);
  day.setHours(0, 0, 0, 0);
  say(f, "yesterday", "user", "before it was installed", day.getTime() - 60_000);
  say(f, "earlier", "user", "earlier the same day", day.getTime() + 60_000);
  const batch = buildDailyReviewBatch(f.store, { ...f.routine, createdAt });
  assert.deepEqual(batch.messageIds, ["earlier"]);
  assert.equal(batch.from, null);
  f.store.close();
});

test("an empty batch is skipped and leaves the cursor untouched", () => {
  const f = fixture();
  say(f, "m1", "user", "already reviewed", 2_000);
  f.store.put("settings", {
    id: dailyReviewCursorId(f.bot.id),
    at: 2_000,
    messageId: "m1",
    updatedAt: 1,
  });
  const batch = buildDailyReviewBatch(f.store, f.routine);
  assert.deepEqual(batch.messageIds, []);
  assert.equal(batch.to, null);
  const task = reviewTask(f, batch);
  advanceDailyReviewCursor(f.store, task);
  assert.deepEqual(readDailyReviewCursor(f.store, f.bot.id), { at: 2_000, id: "m1" });
  const guidance = dailyReviewGuidance(f.store, "run-one");
  assert.match(guidance ?? "", /没有新的对话记录/);
  // A skipped review stays silent: the sentinel produces no message bubble, so a day
  // with nothing to review adds nothing to the conversation.
  assert.match(guidance ?? "", /NO_REPLY/);
  assert.doesNotMatch(guidance ?? "", /本批没有新的对话记录，未写入任何内容/);
  f.store.close();
});

test("only a completed review with content advances the cursor", () => {
  const f = fixture();
  say(f, "m1", "user", "new work", 2_000);
  say(f, "m2", "assistant", "done", 2_100);
  const batch = buildDailyReviewBatch(f.store, f.routine);
  const task = reviewTask(f, batch);
  task.status = "completed";
  advanceDailyReviewCursor(f.store, task);
  assert.deepEqual(readDailyReviewCursor(f.store, f.bot.id), { at: 2_100, id: "m2" });
  f.store.close();
});

test("the review never feeds on its own output or on silent replies", () => {
  const f = fixture();
  say(f, "m1", "user", "real work", 2_000);
  say(f, "m2", "assistant", "NO_REPLY", 2_100, { silent: true });
  const own: Task = {
    id: "own-task",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: DAILY_REVIEW_NAME,
    status: "completed",
    createdAt: 2_200,
    updatedAt: 2_200,
    routine: {
      id: f.routine.id,
      jobId: "job",
      sessionId: "session",
      occurrenceId: "cron:job:1",
      runId: "run",
    },
  };
  f.store.put("tasks", own);
  say(f, "m3", "assistant", "summary of the last review", 2_300, { taskId: own.id });
  const batch = buildDailyReviewBatch(f.store, f.routine);
  assert.deepEqual(batch.messageIds, ["m1"]);
  f.store.close();
});

test("guidance fences the transcript and labels each role", () => {
  const f = fixture();
  say(f, "m1", "user", "跟着做", 2_000);
  say(f, "m2", "assistant", "已完成", 2_100);
  const batch = buildDailyReviewBatch(f.store, f.routine);
  const task = reviewTask(f, batch);
  const guidance = dailyReviewGuidance(f.store, "run-one");
  assert.match(guidance ?? "", /<<<DAILY_REVIEW_BATCH>>>/);
  assert.match(guidance ?? "", /用户：跟着做/);
  assert.match(guidance ?? "", /Bot：已完成/);
  assert.match(guidance ?? "", /本批待复盘内容（2 条）/);
  assert.equal(guidance?.includes(String(task.id)), false);
  f.store.close();
});

test("a large backlog is capped oldest-first and marked truncated for the next review", () => {
  const f = fixture();
  for (let index = 0; index < 130; index++) {
    say(f, `m${String(index).padStart(3, "0")}`, "user", `message ${index}`, 2_000 + index);
  }
  const batch = buildDailyReviewBatch(f.store, f.routine);
  assert.equal(batch.messageIds.length, 120);
  assert.equal(batch.truncated, true);
  assert.equal(batch.messageIds[0], "m000");
  assert.equal(batch.messageIds.at(-1), "m119");
  assert.deepEqual(batch.to, { at: 2_119, id: "m119" });
  f.store.close();
});

test("the guidance is absent for ordinary runs", () => {
  const f = fixture();
  const task: Task = {
    id: "ordinary",
    botId: f.bot.id,
    conversationId: f.conversation.id,
    reportConversationId: f.conversation.id,
    title: "Chat",
    status: "running",
    createdAt: 1,
    updatedAt: 1,
  };
  withRun(f.store, task);
  assert.equal(dailyReviewGuidance(f.store, "run-one"), undefined);
  f.store.close();
});

test("the review prompt uses the shared write policy and avoids daily-log growth", () => {
  assert.match(DAILY_REVIEW_PROMPT, /可重复执行、有完成检查的操作步骤只写进技能/);
  assert.match(DAILY_REVIEW_PROMPT, /不写进 memory\/ 专题或 MEMORY\.md/);
  assert.match(DAILY_REVIEW_PROMPT, /候选相似时再读正文/);
  assert.match(DAILY_REVIEW_PROMPT, /已有同一流程就更新原技能/);
  assert.match(
    DAILY_REVIEW_PROMPT,
    /纠正已有事实时读取当前文档，用 remember 的 replaces 与 expected_revision 精确替换/,
  );
  assert.match(DAILY_REVIEW_PROMPT, /每日笔记及它们的整理由系统维护/);
  assert.doesNotMatch(DAILY_REVIEW_PROMPT, /没有每日记忆日志|不要创建 memory\/YYYY-MM-DD/);
  assert.match(DAILY_REVIEW_PROMPT, /没有长期价值时不写/);
  assert.doesNotMatch(DAILY_REVIEW_PROMPT, /写清 Why|How to apply/);
  assert.match(DAILY_REVIEW_PROMPT, /版本冲突时不得声称完成/);
});
