import assert from "node:assert/strict";
import test from "node:test";
import type { Goal, GoalBrief, GoalTask } from "../contracts.ts";
import {
  BRIEF_REMINDER_MS,
  GoalWakeQueue,
  PLAN_DEADLINE_MS,
  dueWakeups,
  nextInspectionAt,
  planDeadlineAt,
  recheckOverdueAt,
} from "./scheduler.ts";

function goal(id: string, overrides: Partial<Goal> = {}): Goal {
  return {
    id,
    title: `目标 ${id}`,
    intent: "把目标达成",
    conversationId: `c-${id}`,
    status: "active",
    briefVersion: 1,
    interviewRounds: 0,
    hardRules: { requireUserFor: [], requireUserPaths: [] },
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function brief(goalId: string, overrides: Partial<GoalBrief> = {}): GoalBrief {
  return {
    id: `brief-${goalId}`,
    goalId,
    version: 1,
    status: "confirmed",
    summary: "一句话目标",
    kind: "outcome",
    metrics: [
      { id: "m1", name: "体积", unit: "GB", direction: "lte", target: 10, measure: "du -sh ~/Downloads" },
    ],
    constraints: [],
    acceptance: "用户确认后的验收",
    confirmedAt: 1000,
    createdAt: 1000,
    ...overrides,
  };
}

function task(id: string, goalId: string, overrides: Partial<GoalTask> = {}): GoalTask {
  return {
    id,
    goalId,
    title: `任务 ${id}`,
    brief: "把体积降到 10GB 以下",
    status: "assigned",
    reworkCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

test("inspection cadence is derived from the brief and ignores missing/invalid values", () => {
  assert.equal(nextInspectionAt(undefined, 1000), undefined);
  assert.equal(nextInspectionAt({ inspection: { cadenceMinutes: 0 } }, 1000), undefined);
  assert.equal(nextInspectionAt({ inspection: { cadenceMinutes: 60 } }, 1000), 1000 + 60 * 60_000);
});

test("plan deadline and recheck window are computed from stored timestamps", () => {
  assert.equal(planDeadlineAt(task("t1", "g1")), 1000 + PLAN_DEADLINE_MS);
  assert.equal(planDeadlineAt(task("t1", "g1", { status: "authorized" })), undefined);
  assert.equal(recheckOverdueAt(task("t1", "g1", { status: "submitted", updatedAt: 5000 })), 5000 + 30 * 60_000);
  assert.equal(recheckOverdueAt(task("t1", "g1", { status: "submitted" }), 9000), 9000 + 30 * 60_000);
  assert.equal(recheckOverdueAt(task("t1", "g1", { status: "authorized" })), undefined);
});

test("due wakeups: brief reminder after 48h, inspection at cadence, plan deadline, overdue recheck", () => {
  const goals = [goal("g-align", { status: "aligning", briefVersion: 0 }), goal("g-active")];
  const briefs = [
    brief("g-align", { status: "pending_user", id: "b-align", confirmedAt: undefined, createdAt: 0 }),
    brief("g-active", { inspection: { cadenceMinutes: 10 }, confirmedAt: 1000 }),
  ];
  const tasks = [
    task("t-plan", "g-active", { updatedAt: 0 }),
    task("t-sub", "g-active", { status: "submitted", updatedAt: 2000 }),
    task("t-done", "g-active", { status: "done", updatedAt: 0 }),
  ];
  const supervisorOf = { "g-align": "bot-ceo", "g-active": "bot-ceo" };

  const early = dueWakeups({ goals, briefs, tasks, supervisorOf, now: 500 });
  assert.deepEqual(early, []);

  const now = Math.max(BRIEF_REMINDER_MS, PLAN_DEADLINE_MS) + 1;
  const due = dueWakeups({
    goals,
    briefs,
    tasks,
    supervisorOf,
    lastEvidenceAt: { "t-sub": 2000 },
    now: Math.max(now, 2000 + 30 * 60_000),
  });
  const kinds = due.map((item) => `${item.kind}:${item.taskId ?? item.goalId}`);
  assert.deepEqual(kinds.sort(), [
    "brief_reminder:g-align",
    "inspection:g-active",
    "plan_deadline:t-plan",
    "recheck_overdue:t-sub",
  ].sort());
  assert.ok(due.every((item) => item.botId === "bot-ceo"));
  // Every wakeup is stable for a given moment so the caller can dedupe on the key.
  const again = dueWakeups({
    goals,
    briefs,
    tasks,
    supervisorOf,
    lastEvidenceAt: { "t-sub": 2000 },
    now: Math.max(now, 2000 + 30 * 60_000),
  });
  assert.deepEqual(again.map((item) => item.dedupeKey), due.map((item) => item.dedupeKey));
});

test("a recent inspection suppresses the next inspection wakeup", () => {
  const goals = [goal("g1")];
  const briefs = [brief("g1", { inspection: { cadenceMinutes: 10 }, confirmedAt: 0 })];
  const due = dueWakeups({
    goals,
    briefs,
    tasks: [],
    supervisorOf: { g1: "ceo" },
    lastInspectionAt: { g1: 9 * 60_000 },
    now: 15 * 60_000,
  });
  assert.deepEqual(due, []);
});

test("wake queue runs one turn per bot and merges everything queued behind it", () => {
  const queue = new GoalWakeQueue();
  const mk = (key: string): ReturnType<typeof wake> => wake(key);
  function wake(key: string) {
    return { kind: "inspection" as const, goalId: "g1", botId: "ceo", dedupeKey: key, at: 1 };
  }
  assert.equal(queue.request("ceo", mk("a")), "run");
  assert.equal(queue.isBusy("ceo"), true);
  assert.equal(queue.request("ceo", mk("b")), "queued");
  assert.equal(queue.request("ceo", mk("a")), "queued"); // different key
  assert.equal(queue.request("ceo", mk("b")), "queued"); // duplicate deduped
  assert.equal(queue.request("other", mk("c")), "run");

  const next = queue.finish("ceo");
  assert.deepEqual(next.map((item) => item.dedupeKey), ["b", "a"]);
  assert.equal(queue.isBusy("ceo"), true); // still handling the merged batch
  assert.deepEqual(queue.finish("ceo"), []);
  assert.equal(queue.isBusy("ceo"), false);
});
