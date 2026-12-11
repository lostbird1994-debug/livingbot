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

// A review that wrote procedures into memory/ and left skills/ empty looked fine in its
// own conclusion, so the routing decision has to live in the prompt itself: one gate
// order, a merge rule for the same task, and a mandatory answer about reusable steps.
test("the review prompt routes a reusable procedure to a skill instead of to memory", () => {
  assert.match(DAILY_REVIEW_PROMPT, /换个 Bot、换个账号，这条还成立吗/);
  assert.match(DAILY_REVIEW_PROMPT, /写得出「做完了怎么算成功」吗/);
  assert.match(DAILY_REVIEW_PROMPT, /两边都不要写/);
  assert.match(DAILY_REVIEW_PROMPT, /一份技能 = 一个任务类型，不是一次失误/);
  assert.match(DAILY_REVIEW_PROMPT, /主动整合同类/);
  assert.match(DAILY_REVIEW_PROMPT, /不要另建一份平行的/);
  assert.match(DAILY_REVIEW_PROMPT, /description: <什么时候该用我/);
  assert.match(DAILY_REVIEW_PROMPT, /本批可复用步骤：有 \/ 无/);
  // A skill is a method, not a snapshot of one machine: hard-coded absolute paths go stale
  // the moment the workspace moves, and the skill then instructs the model to read nothing.
  assert.match(DAILY_REVIEW_PROMPT, /提炼通用的规则与工作流程/);
  assert.match(DAILY_REVIEW_PROMPT, /不要把绝对路径写死/);
  assert.doesNotMatch(DAILY_REVIEW_PROMPT, /执行步骤（带具体控件、命令、路径）/);
});

// A review that copied the browser's own usage guide into the Bot's skills/ turned a shared
// capability into a stale fork, and its index then pointed every later task at the copy. The
// prompt has to send that case back to the capability's documentation instead of a new skill.
test("the review prompt sends a capability's own method back to its documentation", () => {
  assert.match(DAILY_REVIEW_PROMPT, /它们的用法归它们自己的说明书管，不归你/);
  assert.match(DAILY_REVIEW_PROMPT, /skills\/ 里没有它，不等于它没有说明书/);
  assert.match(DAILY_REVIEW_PROMPT, /不是你的技能，是那件工具的说明书该管的事/);
  assert.match(DAILY_REVIEW_PROMPT, /已有说明书覆盖/);
  assert.match(DAILY_REVIEW_PROMPT, /读别处的说明书是允许的，但只读，不写/);
  // Repeat mistakes used to be routed straight to a new skill, which is how the copy happened.
  assert.doesNotMatch(DAILY_REVIEW_PROMPT, /又犯了同一个错」，那就该是 Skill/);
});
