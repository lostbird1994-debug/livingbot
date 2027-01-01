import assert from "node:assert/strict";
import test from "node:test";
import type {
  Bot,
  Message,
  Run,
  StoredFeedback,
  SubmissionRecord,
  Task,
} from "../../../packages/workbench/src/contracts.ts";
import type { ModelRequestUsage } from "../../../packages/workbench/src/model-usage.ts";
import type { Routine } from "../../../packages/workbench/src/routines.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import {
  dayBounds,
  type InsightsWorld,
  insightsAbilities,
  insightsActivity,
  insightsDetail,
  insightsDigest,
  insightsRangesValid,
  insightsRuns,
  insightsSummary,
  insightsTokens,
  insightsTools,
  loadInsightsWorld,
  outputSpeedOf,
  periodOf,
} from "./insights.ts";
import { buildInsightsCatalog } from "./insights-catalog.ts";
import { emptyKernelSnapshot } from "./insights-kernel.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
// Local noon avoids DST and timezone edge effects in day bucketing.
const base = new Date(2026, 11, 10, 12, 0, 0).getTime();

function bot(id: string, name: string, agentId = `agent-${id}`): Bot {
  return { id, name, agentId, createdAt: base } as unknown as Bot;
}
function task(input: Partial<Task> & { id: string; botId: string }): Task {
  return {
    conversationId: `conv-${input.botId}`,
    reportConversationId: `conv-${input.botId}`,
    title: input.id,
    status: "completed",
    createdAt: base,
    updatedAt: base,
    ...input,
  } as Task;
}
function run(input: Partial<Run> & { id: string; taskId: string }): Run {
  return {
    sessionKey: "agent:test:explicit:test",
    generation: 1,
    state: "completed",
    lastSequence: 1,
    createdAt: base,
    ...input,
  } as Run;
}
function submission(taskId: string, createdAt: number): SubmissionRecord {
  return {
    id: `sub-${taskId}`,
    taskId,
    sessionKey: "agent:test:explicit:test",
    message: "hello",
    state: "accepted",
    createdAt,
  } as SubmissionRecord;
}
function message(input: Partial<Message> & { id: string }): Message {
  return {
    conversationId: "conv",
    role: "assistant",
    blocks: [],
    final: true,
    createdAt: base,
    updatedAt: base,
    ...input,
  } as Message;
}
function emptyWorld(partial: Partial<InsightsWorld> = {}): InsightsWorld {
  return {
    bots: [],
    tasks: [],
    runs: [],
    routines: [],
    submissions: [],
    messages: [],
    feedback: [],
    modelRequests: [],
    tokens: [],
    kernel: emptyKernelSnapshot(),
    abilities: [],
    catalog: buildInsightsCatalog([], {}),
    toolUsage: [],
    ...partial,
  };
}

test("success rate excludes cancelled and active runs from the denominator", () => {
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [
      task({ id: "t-done", botId: "b1" }),
      task({ id: "t-fail", botId: "b1", status: "failed" }),
      task({ id: "t-cancel", botId: "b1", status: "cancelled" }),
      task({ id: "t-interrupt", botId: "b1", status: "interrupted" }),
      task({ id: "t-active", botId: "b1", status: "running" }),
    ],
    runs: [
      run({ id: "r-done", taskId: "t-done", createdAt: base, endedAt: base + 1000 }),
      run({
        id: "r-fail",
        taskId: "t-fail",
        state: "failed",
        createdAt: base,
        endedAt: base + 2000,
      }),
      run({
        id: "r-cancel",
        taskId: "t-cancel",
        state: "cancelled",
        createdAt: base,
        endedAt: base + 3000,
      }),
      run({
        id: "r-interrupt",
        taskId: "t-interrupt",
        state: "interrupted",
        createdAt: base,
        endedAt: base + 4000,
      }),
      run({ id: "r-active", taskId: "t-active", state: "running", createdAt: base }),
    ],
  });
  const summary = insightsSummary(world, { from: base - HOUR, to: base + DAY });
  assert.equal(summary.metrics.runs, 5);
  assert.equal(summary.metrics.completed, 1);
  assert.equal(summary.metrics.failed, 1);
  assert.equal(summary.metrics.cancelled, 1);
  assert.equal(summary.metrics.interrupted, 1);
  assert.equal(summary.metrics.active, 1);
  assert.equal(summary.metrics.successRate, 0.5);
  assert.equal(summary.metrics.durationSamples, 4);
});

test("P50 and P90 use linear interpolation over sorted durations", () => {
  const tasks: Task[] = [];
  const runs: Run[] = [];
  const durations = [1000, 2000, 3000, 4000];
  durations.forEach((duration, index) => {
    tasks.push(task({ id: `t${index}`, botId: "b1" }));
    runs.push(
      run({ id: `r${index}`, taskId: `t${index}`, createdAt: base, endedAt: base + duration }),
    );
  });
  const summary = insightsSummary(emptyWorld({ bots: [bot("b1", "Bot One")], tasks, runs }), {
    from: base - HOUR,
    to: base + HOUR,
  });
  // positions on 4 values: p50 = 2 + (4-2)*... => (n-1)*q = 1.5 → 2500; p90 = 2.7 → 3700
  assert.equal(summary.metrics.durationP50Ms, 2500);
  assert.equal(summary.metrics.durationP90Ms, 3700);
  assert.equal(summary.metrics.durationSamples, 4);
});

test("queue wait, first response and execution time come from stored timestamps", () => {
  const createdAt = base;
  const runAt = base + 1500;
  const submitAt = base + 500;
  const replyAt = base + 4500;
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [task({ id: "t1", botId: "b1", createdAt })],
    runs: [run({ id: "r1", taskId: "t1", createdAt: runAt, endedAt: base + 10_500 })],
    submissions: [submission("t1", submitAt)],
    messages: [
      message({ id: "m-tool", role: "assistant", taskId: "t1", runId: "r1", createdAt: replyAt }),
      message({ id: "m-user", role: "user", taskId: "t1", createdAt: submitAt }),
      message({
        id: "m-late",
        role: "assistant",
        taskId: "t1",
        runId: "r1",
        createdAt: replyAt + 10_000,
      }),
    ],
  });
  const summary = insightsSummary(world, { from: base - HOUR, to: base + DAY });
  assert.equal(summary.metrics.queueP50Ms, 1500);
  assert.equal(summary.metrics.firstResponseP50Ms, 4000);
  assert.equal(summary.metrics.firstResponseSamples, 1);
  assert.equal(summary.metrics.durationP50Ms, 9000);
});

test("a task with no user submission has no first response sample", () => {
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [
      task({
        id: "t1",
        botId: "b1",
        routine: { id: "rt1", jobId: "j", sessionId: "s", occurrenceId: "o", runId: "x" },
      }),
    ],
    runs: [run({ id: "r1", taskId: "t1", createdAt: base, endedAt: base + 1000 })],
    messages: [message({ id: "m1", taskId: "t1", runId: "r1", createdAt: base + 500 })],
  });
  const summary = insightsSummary(world, { from: base - HOUR, to: base + DAY });
  assert.equal(summary.metrics.firstResponseSamples, 0);
  assert.equal(summary.metrics.firstResponseP50Ms, null);
});

test("filters by bot and source, and previous period compares equal-length windows", () => {
  const day1 = base + DAY;
  const day3 = base + 2 * DAY;
  const world = emptyWorld({
    bots: [bot("b1", "Bot One"), bot("b2", "Bot Two")],
    routines: [{ id: "rt1", name: "日报", botId: "b1" } as unknown as Routine],
    tasks: [
      task({ id: "t-chat", botId: "b1", createdAt: day3 }),
      task({
        id: "t-routine",
        botId: "b1",
        createdAt: day3,
        routine: { id: "rt1", jobId: "j", sessionId: "s", occurrenceId: "o", runId: "x" },
      }),
      task({ id: "t-other", botId: "b2", createdAt: day3 }),
      task({ id: "t-old", botId: "b1", createdAt: day1 }),
    ],
    runs: [
      run({ id: "r-chat", taskId: "t-chat", createdAt: day3, endedAt: day3 + 1000 }),
      run({ id: "r-routine", taskId: "t-routine", createdAt: day3, endedAt: day3 + 2000 }),
      run({ id: "r-other", taskId: "t-other", createdAt: day3, endedAt: day3 + 3000 }),
      run({ id: "r-old", taskId: "t-old", createdAt: day1, endedAt: day1 + 1000 }),
    ],
  });
  const range = { from: base + 2 * DAY - 12 * HOUR, to: base + 3 * DAY - 12 * HOUR };
  assert.deepEqual(periodOf(range.from, range.to), {
    from: range.from,
    to: range.to,
    previousFrom: range.from - DAY,
    previousTo: range.from,
  });
  const all = insightsSummary(world, range);
  assert.equal(all.metrics.runs, 3);
  assert.equal(all.previous.runs, 1);
  assert.equal(all.series.length, 1);
  assert.equal(all.previousSeries.length, 1);

  const b1 = insightsSummary(world, { ...range, botId: "b1" });
  assert.equal(b1.metrics.runs, 2);
  const routines = insightsSummary(world, { ...range, source: "routine" });
  assert.equal(routines.metrics.runs, 1);
  assert.equal(routines.breakdown.length, 1);
  assert.equal(routines.breakdown[0]!.kind, "routine");
  assert.equal(routines.breakdown[0]!.name, "日报");
  const chat = insightsSummary(world, { ...range, source: "chat" });
  assert.equal(chat.metrics.runs, 2);
  assert.deepEqual(chat.breakdown.map((row) => row.kind).sort(), ["bot", "bot"]);
});

test("tool calls come from the deduplicated kernel aggregates and failures roll up", () => {
  const day = "2026-12-10";
  const kernel = emptyKernelSnapshot();
  kernel.tools = [
    {
      botId: "b1",
      agentId: "agent-b1",
      day,
      tool: "exec",
      target: "",
      category: "builtin",
      calls: 2,
      failed: 0,
      lastAt: base,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      day,
      tool: "read",
      target: "",
      category: "builtin",
      calls: 2,
      failed: 2,
      lastAt: base,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      day,
      tool: "skills_read",
      target: "invoice",
      category: "skill",
      calls: 1,
      failed: 0,
      lastAt: base,
    },
  ];
  kernel.runTools = [
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r1",
      tool: "exec",
      target: "",
      category: "builtin",
      calls: 2,
      failed: 0,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r1",
      tool: "read",
      target: "",
      category: "builtin",
      calls: 2,
      failed: 2,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r1",
      tool: "skills_read",
      target: "invoice",
      category: "skill",
      calls: 1,
      failed: 0,
    },
  ];
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [task({ id: "t1", botId: "b1" })],
    runs: [run({ id: "r1", taskId: "t1", createdAt: base, endedAt: base + 1000 })],
    kernel,
  });
  const summary = insightsSummary(world, { from: base - HOUR, to: base + HOUR });
  assert.equal(summary.metrics.toolCalls, 5);
  assert.equal(summary.metrics.toolFailed, 2);
  assert.equal(summary.toolSummary.calls, 5);
  assert.equal(summary.toolSummary.failed, 2);
  assert.equal(summary.toolSummary.toolCount, 3);
  assert.equal(summary.toolSummary.runsWithTools, 1);
  const exec = summary.aux.tools.find((row) => row.name === "exec")!;
  const read = summary.aux.tools.find((row) => row.name === "read")!;
  assert.equal(exec.calls, 2);
  assert.equal(exec.failed, 0);
  assert.equal(read.calls, 2);
  assert.equal(read.failed, 2);
  assert.ok(Math.abs(read.share - 0.4) < 1e-9);
});

test("tokens aggregate from kernel rows by day and bot, keeping unattributed rows", () => {
  const day = "2026-12-10";
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [task({ id: "t1", botId: "b1" })],
    runs: [run({ id: "r1", taskId: "t1", createdAt: base, endedAt: base + 1000 })],
    tokens: [
      {
        botId: "b1",
        agentId: "a1",
        day,
        input: 100,
        output: 10,
        cacheRead: 50,
        cacheWrite: 0,
        total: 160,
        calls: 2,
        cost: 0,
      },
      {
        botId: null,
        agentId: "a2",
        day,
        input: 5,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        total: 6,
        calls: 1,
        cost: 0,
      },
    ],
  });
  const global = insightsSummary(world, { from: base - HOUR, to: base + HOUR });
  assert.equal(global.metrics.tokens.total, 160);
  assert.equal(global.metrics.tokens.calls, 2);
  assert.equal(global.metrics.tokens.priced, false);
  assert.equal(global.metrics.tokens.input, 100);
  assert.equal(global.series[0]!.tokensTotal, 160);
  assert.equal(global.metrics.tokens.cost, 0);
  assert.equal(global.unassignedTokens.total, 6);
  assert.equal(global.unassignedTokens.calls, 1);
  assert.equal(global.unassignedTokens.input, 5);
  assert.equal(global.metrics.tokens.total + global.unassignedTokens.total, 166);
  assert.ok(global.aux.notes.some((note) => note.includes("未归属")));

  const botOnly = insightsSummary(world, { from: base - HOUR, to: base + HOUR, botId: "b1" });
  assert.equal(botOnly.metrics.tokens.total, 160);
  assert.equal(botOnly.metrics.tokens.priced, false);
  assert.equal(botOnly.unassignedTokens.total, 6);
  assert.ok(botOnly.aux.notes.some((note) => note.includes("未计价")));
});

test("feedback counts only recorded votes and is attributed through the message's task", () => {
  const feedback = (id: string, sentiment: "up" | "down", createdAt: number): StoredFeedback => ({
    id,
    conversationId: "conv-b1",
    messageId: "m1",
    sentiment,
    reasons: ["other"],
    createdAt,
    updatedAt: createdAt,
  });
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [task({ id: "t1", botId: "b1" })],
    runs: [run({ id: "r1", taskId: "t1", createdAt: base, endedAt: base + 1000 })],
    messages: [message({ id: "m1", role: "assistant", taskId: "t1", runId: "r1" })],
    feedback: [
      feedback("f1", "up", base + 100),
      feedback("f2", "down", base + 200),
      feedback("f3", "up", base - DAY),
    ],
  });
  const summary = insightsSummary(world, { from: base - HOUR, to: base + HOUR });
  assert.equal(summary.aux.feedback.up, 1);
  assert.equal(summary.aux.feedback.down, 1);
  assert.equal(summary.aux.feedback.recent.length, 2);
  assert.equal(summary.aux.feedback.recent[0]!.botName, "Bot One");
});

test("runs listing filters, sorts and caps without losing the total", () => {
  const tasks = [0, 1, 2].map((index) => task({ id: `t${index}`, botId: "b1" }));
  const runs = [
    run({ id: "r0", taskId: "t0", createdAt: base, endedAt: base + 3000 }),
    run({ id: "r1", taskId: "t1", state: "failed", createdAt: base + 1000, endedAt: base + 1500 }),
    run({ id: "r2", taskId: "t2", createdAt: base + 2000, endedAt: base + 2100 }),
  ];
  const world = emptyWorld({ bots: [bot("b1", "Bot One")], tasks, runs });
  const byDuration = insightsRuns(world, {
    from: base - HOUR,
    to: base + HOUR,
    sort: "duration",
    limit: 2,
  });
  assert.equal(byDuration.total, 3);
  assert.deepEqual(
    byDuration.runs.map((row) => row.runId),
    ["r0", "r1"],
  );
  const failed = insightsRuns(world, { from: base - HOUR, to: base + HOUR, outcome: "failed" });
  assert.deepEqual(
    failed.runs.map((row) => row.runId),
    ["r1"],
  );
  assert.equal(failed.runs[0]!.outcome, "failed");
});

test("bot and routine detail reuse the same metrics and the routine inherits its bot's tokens", () => {
  const day = "2026-12-10";
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    routines: [{ id: "rt1", name: "日报", botId: "b1" } as unknown as Routine],
    tasks: [
      task({ id: "t-chat", botId: "b1" }),
      task({
        id: "t-routine",
        botId: "b1",
        routine: { id: "rt1", jobId: "j", sessionId: "s", occurrenceId: "o", runId: "x" },
      }),
    ],
    runs: [
      run({ id: "r-chat", taskId: "t-chat", createdAt: base, endedAt: base + 1000 }),
      run({ id: "r-routine", taskId: "t-routine", createdAt: base, endedAt: base + 2000 }),
    ],
    tokens: [
      {
        botId: "b1",
        agentId: "a1",
        day,
        input: 10,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        total: 11,
        calls: 1,
        cost: 0.01,
      },
    ],
  });
  const botDetail = insightsDetail(world, "bot", "b1", { from: base - HOUR, to: base + HOUR });
  assert.ok(botDetail);
  assert.equal(botDetail.metrics.runs, 2);
  assert.equal(botDetail.routines.length, 1);
  assert.equal(botDetail.routines[0]!.name, "日报");
  assert.equal(botDetail.metrics.tokens.total, 11);
  assert.equal(botDetail.metrics.tokens.priced, true);
  // No recorded model calls: output speed reports an empty pool, never an estimate.
  assert.deepEqual(botDetail.outputSpeed, { speed: null, outputTokens: 0, decodeMs: 0, n: 0 });
  assert.equal(botDetail.series[0]!.outputSpeed, null);

  const routineDetail = insightsDetail(world, "routine", "rt1", {
    from: base - HOUR,
    to: base + HOUR,
  });
  assert.ok(routineDetail);
  assert.equal(routineDetail.metrics.runs, 1);
  assert.equal(routineDetail.target.botId, "b1");
  assert.equal(routineDetail.metrics.tokens.total, 11);
  assert.ok(routineDetail.aux.notes.some((note) => note.includes("无法拆分到单个例程")));
  assert.equal(insightsDetail(world, "bot", "missing", { from: base, to: base + HOUR }), null);
  assert.equal(insightsDetail(world, "routine", "missing", { from: base, to: base + HOUR }), null);
});

test("digest is a compact single-day report and empty ranges stay null-safe", () => {
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [task({ id: "t1", botId: "b1" })],
    runs: [run({ id: "r1", taskId: "t1", state: "failed", createdAt: base, endedAt: base + 1000 })],
  });
  const bounds = dayBounds("2026-12-10");
  assert.ok(bounds);
  const digest = insightsDigest(world, bounds);
  assert.equal(digest.date, "2026-12-10");
  assert.equal(digest.metrics.failed, 1);
  assert.equal(digest.failures.length, 1);
  assert.equal(digest.breakdown[0]!.name, "Bot One");

  const empty = insightsSummary(emptyWorld(), { from: base, to: base + DAY });
  assert.equal(empty.metrics.runs, 0);
  assert.equal(empty.metrics.successRate, null);
  assert.equal(empty.metrics.durationP50Ms, null);
  assert.equal(empty.metrics.tokens.total, 0);
  assert.equal(empty.breakdown.length, 0);
  assert.equal(empty.series.length, 2);
  assert.equal(empty.series[0]!.runs, 0);
});

test("range and day validation accept real windows and reject bad input", () => {
  assert.equal(insightsRangesValid(base, base + DAY), true);
  assert.equal(insightsRangesValid(base, base), false);
  assert.equal(insightsRangesValid(base, base + 400 * DAY), false);
  assert.equal(insightsRangesValid(Number.NaN, base), false);
  assert.equal(dayBounds("2026-02-30"), null);
  assert.equal(dayBounds("not-a-day"), null);
  assert.ok(dayBounds("2026-02-28"));
});

test("model requests aggregate calls, failures and latency per filtered run", () => {
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [task({ id: "t1", botId: "b1" })],
    runs: [run({ id: "r1", taskId: "t1", createdAt: base, endedAt: base + 1000 })],
    modelRequests: [
      {
        id: "m1",
        taskId: "t1",
        runId: "r1",
        callId: "c1",
        durationMs: 1000,
        timeToFirstByteMs: 400,
        outcome: "completed",
      },
      {
        id: "m2",
        taskId: "t1",
        runId: "r1",
        callId: "c2",
        durationMs: 3000,
        timeToFirstByteMs: 800,
        outcome: "error",
      },
    ] satisfies ModelRequestUsage[],
  });
  const summary = insightsSummary(world, { from: base - HOUR, to: base + HOUR });
  assert.equal(summary.metrics.model.calls, 2);
  assert.equal(summary.metrics.model.failed, 1);
  assert.equal(summary.metrics.model.durationP50Ms, 2000);
  assert.equal(summary.metrics.model.ttfbP50Ms, 600);
});

test("loadInsightsWorld reads model request receipts by prefix from the store", () => {
  const store = new WorkbenchStore(":memory:");
  const created = store.put("settings", {
    id: "model-request:abc",
    taskId: "t1",
    runId: "r1",
    callId: "c1",
    durationMs: 10,
    outcome: "completed",
  });
  store.put("settings", { id: "unrelated-setting", value: 1 });
  const world = loadInsightsWorld(store, undefined, { from: base - HOUR, to: base + HOUR });
  assert.equal(world.modelRequests.length, 1);
  assert.equal(world.modelRequests[0]!.id, created.id);
  assert.deepEqual(world.tokens, []);
  store.close();
});

test("summary day focus narrows breakdown and aux to one calendar day inside the range", () => {
  const dayOne = base + DAY;
  const dayTwo = base + 2 * DAY;
  const from = dayBounds("2026-12-10")!.from;
  const to = dayBounds("2026-12-12")!.to;
  const world = emptyWorld({
    bots: [bot("b1", "Bot One")],
    tasks: [
      task({ id: "t1", botId: "b1", title: "First day", createdAt: dayOne }),
      task({ id: "t2", botId: "b1", title: "Second day", createdAt: dayTwo }),
    ],
    runs: [
      run({ id: "r1", taskId: "t1", createdAt: dayOne, endedAt: dayOne + 1000 }),
      run({ id: "r2", taskId: "t2", createdAt: dayTwo, endedAt: dayTwo + 5000 }),
    ],
  });
  const whole = insightsSummary(world, { from, to });
  assert.equal(whole.breakdown[0]!.metrics.runs, 2);
  assert.equal(whole.focus, null);

  const focused = insightsSummary(world, { from, to, day: "2026-12-12" });
  assert.equal(focused.metrics.runs, 2);
  assert.equal(focused.breakdown[0]!.metrics.runs, 1);
  assert.equal(focused.breakdown[0]!.metrics.durationP50Ms, 5000);
  assert.deepEqual(focused.focus, {
    day: "2026-12-12",
    from: dayBounds("2026-12-12")!.from,
    to: dayBounds("2026-12-12")!.to,
  });
  assert.equal(focused.aux.slowest.length, 1);
  assert.equal(focused.aux.slowest[0]!.runId, "r2");

  const outside = insightsSummary(world, { from, to, day: "2026-12-01" });
  assert.equal(outside.focus, null);
  assert.equal(outside.breakdown[0]!.metrics.runs, 2);
});

// ---- Board v2: tokens, tools, abilities, activity ---------------------------

const DAY_KEY = "2026-12-10";
const DAY_FROM = dayBounds(DAY_KEY)!.from;
const DAY_TO = dayBounds(DAY_KEY)!.to;

test("trendFrom pads only the daily series, leaving metrics and shares on the selected range", () => {
  const world = v2World();
  const trendFrom = DAY_FROM - 6 * 24 * 60 * 60_000;
  const plain = insightsSummary(world, { from: DAY_FROM, to: DAY_TO });
  const padded = insightsSummary(world, { from: DAY_FROM, to: DAY_TO, trendFrom });
  assert.equal(plain.series.length, 1);
  assert.equal(padded.series.length, 7);
  assert.equal(padded.series[6]!.day, DAY_KEY);
  assert.equal(padded.series[6]!.runs, plain.series[0]!.runs);
  assert.equal(padded.previousSeries.length, 7);
  // Headline numbers still describe the selected day only.
  assert.equal(padded.metrics.runs, plain.metrics.runs);
  assert.equal(padded.metrics.tokens.total, plain.metrics.tokens.total);
  assert.equal(padded.breakdown[0]!.metrics.runs, plain.breakdown[0]!.metrics.runs);

  const plainTokens = insightsTokens(world, { from: DAY_FROM, to: DAY_TO });
  const paddedTokens = insightsTokens(world, { from: DAY_FROM, to: DAY_TO, trendFrom });
  assert.equal(paddedTokens.series.length, 7);
  assert.equal(paddedTokens.previousSeries.length, 7);
  assert.equal(paddedTokens.speed.series.length, 7);
  assert.equal(paddedTokens.summary.total, plainTokens.summary.total);
  // An earlier trendFrom than the widget asks for is still ignored when coalesced as invalid.
  assert.equal(paddedTokens.summary.calls, plainTokens.summary.calls);
});

function usage(overrides: Partial<Record<string, number>> = {}) {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    total: 0,
    calls: 0,
    cost: 0,
    ...overrides,
  };
}

function abilityFixture(input: {
  kind: "tool" | "method" | "service";
  name: string;
  nativeName: string;
  source?: string;
  access?: Record<string, { enabled: boolean; ready?: boolean; reason?: string }>;
  sharedAccess?: { enabled: boolean; ready?: boolean; reason?: string };
}) {
  return {
    id: `native:${input.kind}:${input.nativeName}`,
    kind: input.kind,
    name: input.name,
    source: input.source ?? "openclaw-bundled",
    configuration: {
      native: {
        nativeName: input.nativeName,
        nativeKind: input.kind === "method" ? "skill" : input.kind,
      },
      ...(input.sharedAccess ? { sharedAccess: input.sharedAccess } : {}),
    },
    access: input.access ?? {},
  } as never;
}

function v2World(): InsightsWorld {
  const kernel = emptyKernelSnapshot();
  kernel.tokenDays = [
    {
      ...usage({ input: 190, output: 16, cacheRead: 20, total: 226, calls: 4 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      model: "model-a",
    },
    {
      ...usage({ input: 20, output: 4, total: 24, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      model: "model-b",
    },
    {
      ...usage({ input: 7, total: 7, calls: 1 }),
      botId: null,
      agentId: "agent-x",
      day: DAY_KEY,
      model: "model-x",
    },
  ];
  kernel.sessions = [
    {
      ...usage({ input: 100, output: 10, cacheRead: 20, total: 130, calls: 2 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      sessionId: "s1",
    },
    {
      ...usage({ input: 40, output: 6, total: 46, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      sessionId: "s2",
    },
    {
      ...usage({ input: 20, output: 4, total: 24, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      sessionId: "s3",
    },
    {
      ...usage({ input: 50, total: 50, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      sessionId: "s-other",
    },
  ];
  kernel.sessionInfo = [
    {
      botId: "b1",
      agentId: "agent-b1",
      sessionId: "s1",
      sessionKey: "key-s1",
      firstAt: base,
      lastAt: base + 4000,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      sessionId: "s2",
      sessionKey: "key-s2",
      firstAt: base,
      lastAt: base + 2000,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      sessionId: "s3",
      sessionKey: "key-s3",
      firstAt: base,
      lastAt: base + 1000,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      sessionId: "s-other",
      sessionKey: "key-other",
      displayName: "定时任务内部",
      firstAt: base,
      lastAt: base + 500,
    },
  ];
  kernel.runs = [
    {
      ...usage({ input: 100, output: 10, cacheRead: 20, total: 130, calls: 2 }),
      botId: "b1",
      agentId: "agent-b1",
      runId: "r1",
      sessionId: "s1",
      toolCalls: 5,
      toolFailed: 1,
    },
    {
      ...usage({ input: 40, output: 6, total: 46, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      runId: "r2",
      sessionId: "s2",
      toolCalls: 4,
      toolFailed: 1,
    },
    {
      ...usage({ input: 20, output: 4, total: 24, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      runId: "r3",
      sessionId: "s3",
      toolCalls: 4,
      toolFailed: 0,
    },
  ];
  kernel.runModels = [
    {
      ...usage({ input: 100, output: 10, cacheRead: 20, total: 130, calls: 2 }),
      botId: "b1",
      agentId: "agent-b1",
      runId: "r1",
      model: "model-a",
    },
    {
      ...usage({ input: 40, output: 6, total: 46, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      runId: "r2",
      model: "model-a",
    },
    {
      ...usage({ input: 20, output: 4, total: 24, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      runId: "r3",
      model: "model-b",
    },
  ];
  kernel.tools = [
    {
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      tool: "exec",
      target: "",
      category: "builtin",
      calls: 3,
      failed: 1,
      lastAt: base + 2000,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      tool: "read",
      target: "",
      category: "builtin",
      calls: 2,
      failed: 0,
      lastAt: base + 1500,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      tool: "rare_tool",
      target: "",
      category: "builtin",
      calls: 2,
      failed: 0,
      lastAt: base + 1200,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      tool: "miniskydive__click",
      target: "miniskydive",
      category: "connector",
      calls: 4,
      failed: 1,
      lastAt: base + 900,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      tool: "skills_read",
      target: "some-skill",
      category: "skill",
      calls: 1,
      failed: 0,
      lastAt: base + 800,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      tool: "ask_user",
      target: "",
      category: "action",
      calls: 1,
      failed: 0,
      lastAt: base + 700,
    },
  ];
  kernel.runTools = [
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r1",
      tool: "exec",
      target: "",
      category: "builtin",
      calls: 3,
      failed: 1,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r1",
      tool: "read",
      target: "",
      category: "builtin",
      calls: 2,
      failed: 0,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r2",
      tool: "miniskydive__click",
      target: "miniskydive",
      category: "connector",
      calls: 4,
      failed: 1,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r3",
      tool: "rare_tool",
      target: "",
      category: "builtin",
      calls: 2,
      failed: 0,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r3",
      tool: "skills_read",
      target: "some-skill",
      category: "skill",
      calls: 1,
      failed: 0,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      runId: "r3",
      tool: "ask_user",
      target: "",
      category: "action",
      calls: 1,
      failed: 0,
    },
  ];
  kernel.toolLastUsed = [
    {
      botId: "b1",
      agentId: "agent-b1",
      tool: "stale_tool",
      target: "",
      category: "builtin",
      lastAt: base - 40 * DAY,
    },
  ];
  const abilities = [
    abilityFixture({ kind: "tool", name: "执行命令", nativeName: "exec" }),
    abilityFixture({ kind: "tool", name: "浏览文件夹", nativeName: "ls" }),
    abilityFixture({ kind: "tool", name: "读取文件", nativeName: "read" }),
    abilityFixture({ kind: "tool", name: "偶尔工具", nativeName: "rare_tool" }),
    abilityFixture({ kind: "tool", name: "陈旧工具", nativeName: "stale_tool" }),
    abilityFixture({ kind: "tool", name: "从未工具", nativeName: "old_tool" }),
    abilityFixture({ kind: "tool", name: "询问", nativeName: "ask_user" }),
    abilityFixture({ kind: "tool", name: "点击", nativeName: "miniskydive__click" }),
    abilityFixture({
      kind: "method",
      name: "some-skill",
      nativeName: "some-skill",
      source: "workspace",
    }),
    abilityFixture({
      kind: "method",
      name: "other-skill",
      nativeName: "other-skill",
      source: "managed",
    }),
    abilityFixture({
      kind: "service",
      name: "MiniSkydive 电脑操控",
      nativeName: "MiniSkydive 电脑操控",
      access: { b1: { enabled: true, ready: true } },
    }),
  ];
  const tasks = [
    task({ id: "t-chat", botId: "b1", title: "聊天任务" }),
    task({
      id: "t-routine",
      botId: "b1",
      title: "例程任务",
      routine: { id: "rt1", jobId: "j", sessionId: "s", occurrenceId: "o", runId: "x" },
    }),
    task({
      id: "t-deleg",
      botId: "b1",
      title: "委派任务",
      delegation: true,
    } as unknown as Partial<Task> & { id: string; botId: string }),
  ];
  return emptyWorld({
    bots: [bot("b1", "Bot One", "agent-b1"), bot("b2", "Bot Two", "agent-b2")],
    tasks,
    runs: [
      run({
        id: "r1",
        taskId: "t-chat",
        sessionKey: "key-s1",
        createdAt: base,
        endedAt: base + 4000,
      }),
      run({
        id: "r2",
        taskId: "t-routine",
        sessionKey: "key-s2",
        createdAt: base + 100,
        endedAt: base + 2100,
      }),
      run({
        id: "r3",
        taskId: "t-deleg",
        sessionKey: "key-s3",
        createdAt: base,
        endedAt: base + 1000,
      }),
    ],
    modelRequests: [
      {
        id: "m1",
        taskId: "t-chat",
        runId: "r1",
        callId: "c1",
        durationMs: 1000,
        timeToFirstByteMs: 400,
        outcome: "completed",
        outputTokens: 10,
        model: "model-a",
      },
      {
        id: "m2",
        taskId: "t-chat",
        runId: "r1",
        callId: "c2",
        durationMs: 500,
        outcome: "error",
        outputTokens: 5,
        model: "model-a",
      },
      {
        id: "m3",
        taskId: "t-chat",
        runId: "r1",
        callId: "c3",
        durationMs: 50,
        outcome: "completed",
        outputTokens: 5,
        model: "model-a",
      },
      {
        id: "m4",
        taskId: "t-chat",
        runId: "r1",
        callId: "c4",
        durationMs: 500,
        outcome: "completed",
        outputTokens: 0,
        model: "model-a",
      },
      {
        id: "m5",
        taskId: "t-chat",
        runId: "r1",
        callId: "c5",
        durationMs: 500,
        outcome: "completed",
      },
      {
        id: "m6",
        taskId: "t-routine",
        runId: "r2",
        callId: "c6",
        durationMs: 500,
        timeToFirstByteMs: 200,
        outcome: "completed",
        outputTokens: 6,
        model: "model-a",
      },
      {
        id: "m7",
        taskId: "t-deleg",
        runId: "r3",
        callId: "c7",
        durationMs: 200,
        outcome: "completed",
        outputTokens: 4,
        model: "model-b",
      },
    ] satisfies ModelRequestUsage[],
    kernel,
    abilities,
    catalog: buildInsightsCatalog(abilities, {
      miniskydive: { enabled: true },
      "QQ 邮箱": { enabled: false },
    }),
    toolUsage: [
      {
        id: "tool-usage:tc1",
        toolCallId: "tc1",
        toolName: "exec",
        target: "",
        category: "builtin",
        agentId: "agent-b1",
        runId: "r1",
        durationMs: 400,
        at: base + 100,
        recordedAt: base + 100,
      },
      {
        id: "tool-usage:tc2",
        toolCallId: "tc2",
        toolName: "miniskydive__click",
        target: "miniskydive",
        category: "connector",
        agentId: "agent-b1",
        runId: "r2",
        durationMs: 100,
        at: base + 200,
        recordedAt: base + 200,
      },
    ],
  });
}

test("summary exposes bySource, byModel, toolSummary and run-level throughput", () => {
  const world = v2World();
  const summary = insightsSummary(world, { from: DAY_FROM, to: DAY_TO });
  assert.equal(summary.metrics.tokens.total, 250);
  assert.equal(summary.unassignedTokens.total, 7);
  assert.deepEqual(
    summary.bySource.map((row) => [row.source, row.metrics.runs, row.metrics.tokens.total]),
    [
      ["chat", 1, 130],
      ["routine", 1, 46],
      ["delegation", 1, 24],
    ],
  );
  assert.deepEqual(
    summary.byModel.map((row) => [row.key, row.slice.total, row.runs, row.avgPerRun]),
    [
      ["model-a", 226, 2, 113],
      ["model-b", 24, 1, 24],
    ],
  );
  assert.equal(summary.byModel[0]!.share, 226 / 250);
  assert.equal(summary.byModel[0]!.previousTotal, null);
  assert.equal(summary.byModel[0]!.priced, false);
  assert.deepEqual(summary.toolSummary, {
    calls: 13,
    failed: 2,
    toolCount: 6,
    runsWithTools: 3,
  });
  assert.deepEqual(summary.runSpeed, { p50: 3, p90: 3.8, n: 3 });
  // Generation-phase speed pools output tokens over (duration − time to first byte);
  // calls without a first-byte timestamp are left out of the pool.
  assert.deepEqual(summary.outputSpeed, {
    speed: (16 / 900) * 1000,
    outputTokens: 16,
    decodeMs: 900,
    n: 2,
  });
  // Breakdown rows carry their own run-level throughput for the card/table speed column.
  for (const row of summary.breakdown) {
    assert.equal(typeof row.runSpeed.p50, "number");
    assert.ok(row.runSpeed.n > 0);
  }
  assert.ok(summary.breakdown.length > 0);
  const day = summary.series[0]!;
  assert.equal(day.runSpeedP50, 3);
  assert.equal(day.runSpeedN, 3);
  assert.equal(day.outputSpeed, (16 / 900) * 1000);
  assert.equal(day.outputSpeedN, 2);
  assert.equal(day.sources.chat.completed, 1);
  assert.equal(day.sources.routine.runs, 1);
  assert.equal(day.sources.delegation.runs, 1);
  assert.equal(day.tokensTotal, 250);
});

test("summary nonRoutine splits chat conversations, turns, feedback and delegation executors", () => {
  const baseWorld = v2World();
  const tasks = baseWorld.tasks.map((entry) =>
    entry.id === "t-deleg"
      ? {
          ...entry,
          delegation: {
            executor: "内置子代理",
            sessionKey: "key-s3",
            parentRunId: "r1",
            toolCallId: "tc",
          },
        }
      : entry,
  );
  tasks.push(
    task({ id: "t-chat-2", botId: "b1", conversationId: "conv-other", createdAt: base + 1000 }),
  );
  const world: InsightsWorld = {
    ...baseWorld,
    tasks,
    runs: [
      ...baseWorld.runs,
      run({
        id: "r4",
        taskId: "t-chat-2",
        sessionKey: "key-s4",
        createdAt: base + 1000,
        endedAt: base + 2000,
      }),
    ],
    submissions: [
      submission("t-chat", base + 5),
      submission("t-chat", base + 50),
      { ...submission("t-chat", base + 60), id: "hidden", hiddenInput: true },
    ],
    feedback: [
      {
        id: "f1",
        conversationId: "conv-b1",
        messageId: "m-chat",
        sentiment: "up",
        reasons: [],
        createdAt: base + 10,
        updatedAt: base + 10,
      },
      {
        id: "f2",
        conversationId: "conv-b1",
        messageId: "m-chat",
        sentiment: "down",
        reasons: ["other"],
        createdAt: base + 20,
        updatedAt: base + 20,
      },
    ],
  };
  const summary = insightsSummary(world, { from: DAY_FROM, to: DAY_TO });
  const chat = summary.nonRoutine.chat;
  assert.deepEqual(
    {
      conversations: chat.conversations,
      runs: chat.runs,
      submissions: chat.submissions,
      avgTurnsPerConversation: chat.avgTurnsPerConversation,
      feedback: chat.feedback,
      runSpeed: chat.runSpeed,
    },
    {
      conversations: 2,
      runs: 2,
      submissions: 2,
      avgTurnsPerConversation: 1,
      feedback: { up: 1, down: 1 },
      runSpeed: { p50: 2.5, p90: 2.5, n: 1 },
    },
  );
  assert.equal(chat.byBot.length, 1);
  assert.equal(chat.byBot[0]?.botId, "b1");
  assert.equal(chat.byBot[0]?.runs, 2);
  assert.equal(chat.byBot[0]?.successRate, 1);
  assert.equal(chat.byBot[0]?.tokensTotal, 130);
  assert.deepEqual(summary.nonRoutine.delegation, {
    runs: 1,
    bots: 1,
    executors: [{ executor: "内置子代理", runs: 1, completed: 1, failed: 0, successRate: 1 }],
  });
  // The source filter narrows run metrics but the non-routine sections keep both sources.
  const routineOnly = insightsSummary(world, { from: DAY_FROM, to: DAY_TO, source: "routine" });
  assert.equal(routineOnly.metrics.runs, 1);
  assert.equal(routineOnly.nonRoutine.chat.runs, 2);
  assert.equal(routineOnly.nonRoutine.delegation.runs, 1);
});

test("tokens endpoint splits sources, models, bots and sessions with Tok/S", () => {
  const world = v2World();
  const tokens = insightsTokens(world, { from: DAY_FROM, to: DAY_TO });
  assert.equal(tokens.summary.total, 250);
  assert.equal(tokens.unassigned.total, 7);
  assert.equal(tokens.series.length, 1);
  assert.equal(tokens.series[0]!.sources.unassigned.total, 7);
  assert.deepEqual(
    tokens.bySource.map((row) => [row.key, row.slice.total, row.runs ?? null]),
    [
      ["chat", 130, 1],
      ["routine", 46, 1],
      ["delegation", 24, 1],
      ["other", 50, null],
    ],
  );
  assert.equal(tokens.bySource[3]!.avgPerRun, null);
  assert.equal(
    tokens.bySource.reduce((sum, row) => sum + row.slice.total, 0),
    250,
  );
  assert.deepEqual(
    tokens.byBot.map((row) => [row.botId, row.label, row.slice.total, row.runs, row.avgPerRun]),
    [["b1", "Bot One", 250, 3, 250 / 3]],
  );
  assert.equal(tokens.byModel[0]!.key, "model-a");
  assert.equal(tokens.byModel[0]!.runs, 2);
  assert.equal(tokens.speed.calls.n, 3);
  assert.equal(tokens.speed.calls.hasData, true);
  assert.equal(tokens.speed.calls.p50, 12);
  assert.equal(tokens.speed.calls.p90, 18.4);
  assert.equal(tokens.speed.calls.ttfbP50, 300);
  assert.deepEqual(tokens.speed.runs, { p50: 3, p90: 3.8, n: 3 });
  assert.equal(tokens.speed.series.length, 1);
  assert.equal(tokens.speed.series[0]!.p50, 12);
  assert.equal(tokens.speed.series[0]!.n, 3);
  assert.deepEqual(
    tokens.speed.byModel.map((row) => [
      row.model,
      row.calls,
      row.outputTokens,
      row.p50,
      row.ttfbP50,
    ]),
    [
      ["model-a", 2, 16, 11, 300],
      ["model-b", 1, 4, 20, null],
    ],
  );
  assert.deepEqual(
    tokens.speed.bySource.map((row) => [row.source, row.calls, row.p50]),
    [
      ["chat", 1, 10],
      ["routine", 1, 12],
      ["delegation", 1, 20],
    ],
  );
  assert.equal(tokens.topSessions.length, 4);
  const top = tokens.topSessions[0]!;
  assert.equal(top.sessionId, "s1");
  assert.equal(top.source, "chat");
  assert.equal(top.title, "聊天任务");
  assert.equal(top.slice.total, 130);
  assert.equal(top.speedP50, 10);
  assert.equal(top.speedN, 1);
  assert.equal(top.runSpeedP50, 2.5);
  assert.equal(top.taskId, "t-chat");
  assert.equal(top.runId, "r1");
  const other = tokens.topSessions.find((row) => row.sessionId === "s-other")!;
  assert.equal(other.source, "other");
  assert.equal(other.title, "定时任务内部");
  assert.equal(other.speedN, 0);
  assert.equal(other.speedP50, null);
  assert.ok(tokens.notes.some((note) => note.includes("不回填")));

  const routine = insightsTokens(world, {
    from: DAY_FROM,
    to: DAY_TO,
    source: "routine",
  });
  assert.equal(routine.summary.total, 46);
  assert.deepEqual(
    routine.bySource.map((row) => row.key),
    ["routine"],
  );
  assert.equal(routine.speed.calls.n, 1);
  assert.equal(routine.speed.calls.p50, 12);
  assert.equal(routine.topSessions.length, 1);
  assert.equal(routine.topSessions[0]!.sessionId, "s2");

  const empty = insightsTokens(v2World(), {
    from: DAY_FROM,
    to: DAY_TO,
    botId: "b2",
  });
  assert.equal(empty.summary.total, 0);
  assert.equal(empty.speed.calls.hasData, false);
  assert.equal(empty.speed.calls.n, 0);
  assert.equal(empty.topSessions.length, 0);
});

test("token other breakdown splits voice assistant, cron, subagent and residual", () => {
  const world = v2World();
  // s-other becomes the voice assistant backend session (50 tokens).
  world.kernel.sessionInfo = world.kernel.sessionInfo.map((info) =>
    info.sessionId === "s-other"
      ? { ...info, sessionKey: "agent:agent-b1:qwen-audio-agent:user_personal:backend" }
      : info,
  );
  // Cron (30) and subagent (20) sessions, plus 10 kernel tokens no session row claims.
  world.kernel.tokenDays.push(
    {
      ...usage({ input: 30, total: 30, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      model: "model-c",
    },
    {
      ...usage({ input: 20, total: 20, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      model: "model-c",
    },
    {
      ...usage({ input: 10, total: 10, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      model: "model-c",
    },
  );
  world.kernel.sessions.push(
    {
      ...usage({ input: 30, total: 30, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      sessionId: "s-cron",
    },
    {
      ...usage({ input: 20, total: 20, calls: 1 }),
      botId: "b1",
      agentId: "agent-b1",
      day: DAY_KEY,
      sessionId: "s-sub",
    },
  );
  world.kernel.sessionInfo.push(
    {
      botId: "b1",
      agentId: "agent-b1",
      sessionId: "s-cron",
      sessionKey: "agent:agent-b1:cron:job-1",
      firstAt: base,
      lastAt: base + 1,
    },
    {
      botId: "b1",
      agentId: "agent-b1",
      sessionId: "s-sub",
      sessionKey: "agent:agent-b1:subagent:sub-1",
      firstAt: base,
      lastAt: base + 1,
    },
  );
  const tokens = insightsTokens(world, { from: DAY_FROM, to: DAY_TO });
  const other = tokens.bySource.find((row) => row.key === "other")!;
  assert.equal(other.slice.total, 110);
  assert.deepEqual(
    tokens.otherBreakdown.map((row) => [row.key, row.label, row.slice.total]),
    [
      ["voice", "语音助手后台", 50],
      ["cron", "定时任务内部", 30],
      ["subagent", "子代理", 20],
      ["other", "其他内核会话", 10],
    ],
  );
  assert.equal(
    tokens.otherBreakdown.reduce((sum, row) => sum + row.slice.total, 0),
    other.slice.total,
  );
  // A concrete source filter never carries the "other" bucket.
  assert.deepEqual(
    insightsTokens(world, { from: DAY_FROM, to: DAY_TO, source: "chat" }).otherBreakdown,
    [],
  );
});

test("tools endpoint reports categories, trend, aliases, durations and rare tools", () => {
  const world = v2World();
  const tools = insightsTools(world, { from: DAY_FROM, to: DAY_TO, now: base + HOUR });
  assert.equal(tools.summary.calls, 13);
  assert.equal(tools.summary.failed, 2);
  assert.equal(tools.summary.toolCount, 6);
  assert.equal(tools.summary.failureRate, 2 / 13);
  assert.equal(tools.summary.runsWithToolsShare, 1);
  assert.equal(tools.summary.avgToolsPerRun, 13 / 3);
  assert.equal(tools.summary.durationSamples, 2);
  assert.equal(tools.summary.avgDurationMs, 250);
  assert.deepEqual(tools.trendTools, [
    "miniskydive__click",
    "exec",
    "rare_tool",
    "read",
    "ask_user",
  ]);
  assert.equal(tools.series.length, 1);
  assert.deepEqual(tools.series[0]!.top, {
    miniskydive__click: 4,
    exec: 3,
    rare_tool: 2,
    read: 2,
    ask_user: 1,
  });
  assert.equal(tools.series[0]!.other, 1);
  assert.equal(tools.series[0]!.calls, 13);
  assert.deepEqual(
    tools.byCategory.map((row) => [row.category, row.calls, row.failed]),
    [
      ["builtin", 7, 1],
      ["connector", 4, 1],
      ["skill", 1, 0],
      ["action", 1, 0],
    ],
  );
  const click = tools.tools.find((row) => row.tool === "miniskydive__click")!;
  assert.equal(click.alias, "点击");
  assert.equal(click.category, "connector");
  assert.equal(click.connector, "miniskydive");
  assert.equal(click.calls, 4);
  assert.equal(click.failureRate, 0.25);
  assert.equal(click.avgDurationMs, 100);
  assert.equal(click.durationSamples, 1);
  assert.equal(click.botCount, 1);
  assert.deepEqual(click.bots, [{ botId: "b1", botName: "Bot One", calls: 4, failed: 1 }]);
  assert.deepEqual(click.trend, [{ day: DAY_KEY, calls: 4 }]);
  const exec = tools.tools.find((row) => row.tool === "exec")!;
  assert.equal(exec.alias, "执行命令");
  assert.equal(exec.avgDurationMs, 400);
  assert.equal(tools.tools[0]!.tool, "miniskydive__click");

  const neverNames = tools.rare.never.map((row) => row.tool);
  assert.ok(neverNames.includes("old_tool"));
  assert.ok(neverNames.includes("stale_tool"));
  assert.ok(neverNames.includes("ls"));
  assert.ok(neverNames.includes("QQ 邮箱"));
  assert.ok(!neverNames.includes("miniskydive"));
  const staleEntry = tools.rare.never.find((row) => row.tool === "stale_tool")!;
  assert.equal(staleEntry.daysSince, 40);
  assert.equal(staleEntry.source, "openclaw-bundled");
  assert.deepEqual(
    tools.rare.seldom.map((row) => [row.tool, row.calls]),
    [
      ["ask_user", 1],
      ["rare_tool", 2],
      ["read", 2],
      ["exec", 3],
      ["miniskydive__click", 4],
    ],
  );
  assert.ok(tools.rare.seldom.every((row) => row.category !== "skill"));
  assert.deepEqual(
    tools.rare.stale.map((row) => [row.tool, row.daysSince, row.calls]),
    [["stale_tool", 40, 0]],
  );
  assert.deepEqual(tools.catalog, { tools: 8, connectors: 2, skills: 2 });
  assert.ok(tools.notes.some((note) => note.includes("dispatch_action")));

  const emptyDuration = insightsTools(emptyWorld({ bots: [bot("b1", "Bot One")] }), {
    from: DAY_FROM,
    to: DAY_TO,
    now: base,
  });
  assert.equal(emptyDuration.summary.avgDurationMs, null);
  assert.equal(emptyDuration.summary.calls, 0);
});

test("abilities endpoint summarizes connectors, skills, coverage and usage", () => {
  const world = v2World();
  const abilities = insightsAbilities(world, { from: DAY_FROM, to: DAY_TO });
  assert.deepEqual(abilities.summary.installed, { skills: 2, connectors: 2, tools: 8, total: 12 });
  assert.deepEqual(abilities.summary.used, { skills: 1, connectors: 1, tools: 5, total: 7 });
  assert.equal(abilities.summary.coverage, 7 / 12);
  assert.equal(abilities.summary.zeroUsed, 5);
  assert.equal(abilities.summary.uses, 13);
  assert.equal(abilities.summary.bots, 1);
  assert.deepEqual(abilities.tools, { installed: 8, used: 5 });

  const sky = abilities.connectors.find((row) => row.id === "miniskydive")!;
  assert.equal(sky.name, "MiniSkydive 电脑操控");
  assert.equal(sky.state, "connected");
  assert.equal(sky.connected, true);
  assert.equal(sky.enabled, true);
  assert.equal(sky.calls, 4);
  assert.equal(sky.failed, 1);
  assert.equal(sky.failureRate, 0.25);
  assert.equal(sky.avgDurationMs, 100);
  assert.equal(sky.botCount, 1);
  assert.deepEqual(sky.botIds, ["b1"]);
  assert.equal(sky.lastAt, base + 900);
  assert.deepEqual(
    sky.topTools.map((row) => [row.tool, row.alias, row.calls, row.failed, row.avgDurationMs]),
    [["miniskydive__click", "点击", 4, 1, 100]],
  );
  const mail = abilities.connectors.find((row) => row.id === "QQ 邮箱")!;
  assert.equal(mail.state, "disabled");
  assert.equal(mail.calls, 0);
  assert.equal(mail.botCount, 0);

  assert.equal(abilities.skills.installed, 2);
  assert.equal(abilities.skills.usedCount, 1);
  assert.deepEqual(
    abilities.skills.used.map((row) => [
      row.name,
      row.calls,
      row.botCount,
      row.source,
      row.installed,
    ]),
    [["some-skill", 1, 1, "workspace", true]],
  );
  assert.deepEqual(abilities.skills.unused, [
    { name: "other-skill", alias: "other-skill", source: "managed" },
  ]);
  assert.ok(abilities.notes.some((note) => note.includes("skills_read")));
});

test("abilities keep unlisted skill read targets out of coverage and note them", () => {
  const world = v2World();
  world.kernel.tools.push({
    botId: "b1",
    agentId: "agent-b1",
    day: DAY_KEY,
    tool: "skills_read",
    target: "ghost-skill",
    category: "skill",
    calls: 1,
    failed: 0,
    lastAt: base + 850,
  });
  const abilities = insightsAbilities(world, { from: DAY_FROM, to: DAY_TO });
  assert.equal(abilities.skills.installed, 2);
  assert.equal(abilities.skills.usedCount, 1);
  assert.equal(abilities.summary.used.skills, 1);
  assert.equal(abilities.summary.zeroUsed, 5);
  assert.deepEqual(
    abilities.skills.used.map((row) => [row.name, row.installed, row.source ?? null]),
    [
      ["ghost-skill", false, null],
      ["some-skill", true, "workspace"],
    ],
  );
  assert.deepEqual(abilities.skills.unused, [
    { name: "other-skill", alias: "other-skill", source: "managed" },
  ]);
  assert.ok(abilities.notes.some((note) => note.includes("ghost-skill")));
});

test("token source split attributes run usage to the day each slice happened", () => {
  const world = v2World();
  world.kernel.tokenDays.push({
    ...usage({ input: 60, output: 4, cacheRead: 10, total: 74, calls: 1 }),
    botId: "b1",
    agentId: "agent-b1",
    day: "2026-12-09",
    model: "model-a",
  });
  const dayRow = world.kernel.tokenDays.find(
    (row) => row.botId === "b1" && row.day === DAY_KEY && row.model === "model-a",
  )!;
  Object.assign(dayRow, usage({ input: 130, output: 12, cacheRead: 10, total: 152, calls: 3 }));
  world.kernel.runModels = world.kernel.runModels.flatMap((row) =>
    row.runId !== "r1"
      ? [row]
      : [
          { ...row, day: "2026-12-09", input: 60, output: 4, cacheRead: 10, total: 74, calls: 1 },
          { ...row, day: DAY_KEY, input: 40, output: 6, cacheRead: 10, total: 56, calls: 1 },
        ],
  );
  const from = base - DAY;
  const tokens = insightsTokens(world, { from, to: DAY_TO });
  assert.equal(tokens.summary.total, 250);
  const firstDay = tokens.series.find((point) => point.day === "2026-12-09")!;
  const secondDay = tokens.series.find((point) => point.day === DAY_KEY)!;
  assert.equal(firstDay.total, 74);
  assert.equal(firstDay.sources.chat.total, 74);
  assert.equal(firstDay.sources.other.total, 0);
  assert.equal(secondDay.total, 176);
  assert.equal(secondDay.sources.chat.total, 56);
  assert.equal(secondDay.sources.routine.total, 46);
  assert.equal(secondDay.sources.delegation.total, 24);
  assert.equal(secondDay.sources.other.total, 50);
  const sourceTotal = tokens.bySource.reduce((sum, row) => sum + row.slice.total, 0);
  assert.equal(sourceTotal, tokens.summary.total);
});

test("token source split clamps over-attributed run usage to the daily row", () => {
  const world = v2World();
  world.kernel.runModels.push({
    ...usage({ input: 999999, total: 999999, calls: 99 }),
    botId: "b1",
    agentId: "agent-b1",
    runId: "r1",
    model: "model-a",
    day: DAY_KEY,
  });
  const tokens = insightsTokens(world, { from: DAY_FROM, to: DAY_TO });
  assert.equal(tokens.summary.total, 250);
  const dayPoint = tokens.series.find((point) => point.day === DAY_KEY)!;
  const sources =
    dayPoint.sources.chat.total +
    dayPoint.sources.routine.total +
    dayPoint.sources.delegation.total +
    dayPoint.sources.other.total;
  assert.equal(sources, dayPoint.total);
  const summarySources = tokens.bySource.reduce((sum, row) => sum + row.slice.total, 0);
  assert.equal(summarySources, 250);
});

test("activity returns daily points for the requested window and filters", () => {
  const world = v2World();
  const activity = insightsActivity(world, { days: 3, now: base });
  assert.deepEqual(
    activity.days.map((day) => day.day),
    ["2026-12-08", "2026-12-09", "2026-12-10"],
  );
  const today = activity.days[2]!;
  assert.equal(today.runs, 3);
  assert.equal(today.failed, 0);
  assert.equal(today.tokens, 250);
  assert.equal(today.toolCalls, 13);
  assert.equal(today.toolsFailed, 2);
  assert.equal(activity.days[0]!.runs, 0);
  assert.equal(activity.days[0]!.tokens, 0);

  const routine = insightsActivity(world, { days: 1, now: base, source: "routine" });
  assert.equal(routine.days.length, 1);
  assert.equal(routine.days[0]!.runs, 1);
  assert.equal(routine.days[0]!.tokens, 46);
  assert.equal(routine.days[0]!.toolCalls, 4);

  const otherBot = insightsActivity(world, { days: 1, now: base, botId: "b2" });
  assert.equal(otherBot.days[0]!.runs, 0);
  assert.equal(otherBot.days[0]!.tokens, 0);
});

test("call-level Tok/S pairs recorded call durations with per-call transcript output tokens", () => {
  const world = v2World();
  const requestBase = {
    taskId: "t-chat",
    runId: "r1",
    outcome: "completed" as const,
  };
  world.modelRequests = [
    { ...requestBase, id: "p1", callId: "r1:model:1", durationMs: 1000, timeToFirstByteMs: 300 },
    { ...requestBase, id: "p2", callId: "r1:model:2", durationMs: 500 },
  ];
  world.kernel.runCalls = [
    { botId: "b1", agentId: "agent-b1", runId: "r1", outputTokens: 300, model: "model-a" },
    { botId: "b1", agentId: "agent-b1", runId: "r1", outputTokens: 100, model: "model-a" },
  ];
  const tokens = insightsTokens(world, { from: DAY_FROM, to: DAY_TO });
  assert.deepEqual(tokens.speed.calls, { p50: 250, p90: 290, n: 2, ttfbP50: 300, hasData: true });
  // Pooled generation-phase speed: 300 tokens over 1000ms − 300ms first-byte wait;
  // the second call has no first-byte timestamp and stays out of the pool.
  assert.deepEqual(tokens.speed.output, {
    speed: (300 / 700) * 1000,
    outputTokens: 300,
    decodeMs: 700,
    n: 1,
  });
  assert.deepEqual(
    tokens.speed.byModel.map((row) => [row.model, row.calls, row.p50, row.ttfbP50]),
    [
      ["model-a", 2, 250, 300],
      ["model-b", 0, null, null],
    ],
  );
  // An error call still consumes its transcript slot; only completed calls become samples.
  world.modelRequests = [
    { ...requestBase, id: "p1", callId: "r1:model:1", durationMs: 1000, outcome: "error" },
    { ...requestBase, id: "p2", callId: "r1:model:2", durationMs: 500 },
  ];
  world.kernel.runCalls = [
    { botId: "b1", agentId: "agent-b1", runId: "r1", outputTokens: 300, model: "model-a" },
    { botId: "b1", agentId: "agent-b1", runId: "r1", outputTokens: 100, model: "model-a" },
  ];
  const partial = insightsTokens(world, { from: DAY_FROM, to: DAY_TO });
  assert.deepEqual(partial.speed.calls, { p50: 200, p90: 200, n: 1, ttfbP50: null, hasData: true });
  // A failed attempt with zero output keeps its transcript slot, so later calls still line up.
  world.modelRequests = [
    { ...requestBase, id: "p1", callId: "r1:model:1", durationMs: 1000, timeToFirstByteMs: 300 },
    { ...requestBase, id: "p2", callId: "r1:model:2", durationMs: 500 },
    { ...requestBase, id: "p3", callId: "r1:model:3", durationMs: 1000, outcome: "error" },
  ];
  world.kernel.runCalls = [
    { botId: "b1", agentId: "agent-b1", runId: "r1", outputTokens: 300, model: "model-a" },
    { botId: "b1", agentId: "agent-b1", runId: "r1", outputTokens: 100, model: "model-a" },
    { botId: "b1", agentId: "agent-b1", runId: "r1", outputTokens: 0, model: "model-a" },
  ];
  const withErrorSlot = insightsTokens(world, { from: DAY_FROM, to: DAY_TO });
  assert.deepEqual(withErrorSlot.speed.calls, {
    p50: 250,
    p90: 290,
    n: 2,
    ttfbP50: 300,
    hasData: true,
  });
  // Counts that do not line up are left out rather than guessed.
  world.kernel.runCalls = world.kernel.runCalls.slice(0, 1);
  const misaligned = insightsTokens(world, { from: DAY_FROM, to: DAY_TO });
  assert.deepEqual(misaligned.speed.calls, {
    p50: null,
    p90: null,
    n: 0,
    ttfbP50: null,
    hasData: false,
  });
});

test("output speed pools tokens over decode time and ignores calls without a first-byte time", () => {
  assert.deepEqual(
    outputSpeedOf([
      { outputTokens: 100, decodeMs: 1000 },
      { outputTokens: 300, decodeMs: 2000 },
      { outputTokens: 50, decodeMs: null },
      { outputTokens: 0, decodeMs: 500 },
    ]),
    { speed: (400 / 3000) * 1000, outputTokens: 400, decodeMs: 3000, n: 2 },
  );
  assert.deepEqual(outputSpeedOf([{ outputTokens: 10, decodeMs: null }]), {
    speed: null,
    outputTokens: 0,
    decodeMs: 0,
    n: 0,
  });

  // Detail scopes output speed to the target: a routine sees only its own calls,
  // while its Bot sees every call the Bot made.
  const world = v2World();
  const routine = insightsDetail(world, "routine", "rt1", { from: DAY_FROM, to: DAY_TO });
  assert.ok(routine);
  assert.deepEqual(routine.outputSpeed, {
    speed: (6 / 300) * 1000,
    outputTokens: 6,
    decodeMs: 300,
    n: 1,
  });
  const botDetail = insightsDetail(world, "bot", "b1", { from: DAY_FROM, to: DAY_TO });
  assert.ok(botDetail);
  assert.deepEqual(botDetail.outputSpeed, {
    speed: (16 / 900) * 1000,
    outputTokens: 16,
    decodeMs: 900,
    n: 2,
  });
});
