import assert from "node:assert/strict";
import test from "node:test";
import type { GoalLedgerEntry, GoalReservation, GoalTask } from "../contracts.ts";
import {
  BUDGET_WARN_RATIO,
  MIN_EXECUTOR_RESERVE_CNY,
  SUPERVISOR_RESERVE_CNY,
  activeReservedCny,
  budgetAlertLevel,
  estimateReserveCny,
  evaluateRunBudget,
  executorRunBudget,
  goalSpentCny,
  mergeLedgerEntry,
  minimumTopUpCny,
  taskSpentCny,
  unpricedCapExceeded,
  unpricedUsage,
} from "./budget.ts";

function entry(overrides: Partial<GoalLedgerEntry> = {}): GoalLedgerEntry {
  return {
    id: "r1",
    goalId: "g1",
    scope: "goal",
    taskId: "t1",
    runId: "r1",
    role: "executor",
    amountCny: 2,
    priced: true,
    unpriced: false,
    settledAt: 1,
    at: 1,
    ...overrides,
  };
}

function reservation(overrides: Partial<GoalReservation> = {}): GoalReservation {
  return {
    id: "res1",
    goalId: "g1",
    taskId: "t1",
    role: "executor",
    amountCny: 1.5,
    createdAt: 1,
    ...overrides,
  };
}

test("reserve estimate: flat for supervisor, max(1, cap/runs) for executor", () => {
  assert.equal(estimateReserveCny("supervisor", 100, 10), SUPERVISOR_RESERVE_CNY);
  assert.equal(estimateReserveCny("executor", 30, 10), 3);
  assert.equal(estimateReserveCny("executor", 5, 10), MIN_EXECUTOR_RESERVE_CNY);
  assert.equal(estimateReserveCny("executor", 10, 0), 10);
  assert.equal(estimateReserveCny("executor", 10, Number.NaN), 10);
});

test("evaluateRunBudget is a hard gate", () => {
  assert.equal(evaluateRunBudget({ spentCny: 0, reservedCny: 0, reserveNextCny: 1 }).ok, false);
  assert.equal(
    evaluateRunBudget({ spentCny: 0, reservedCny: 0, reserveNextCny: 1 }).reason,
    "not_approved",
  );
  // 4 spent + 3 held + 3 next = 10 ≤ 10
  const fits = evaluateRunBudget({ approvedBudgetCny: 10, spentCny: 4, reservedCny: 3, reserveNextCny: 3 });
  assert.deepEqual(fits, { ok: true, usedCny: 10, remainingCny: 0 });
  const over = evaluateRunBudget({ approvedBudgetCny: 10, spentCny: 4, reservedCny: 3, reserveNextCny: 3.01 });
  assert.equal(over.ok, false);
  assert.equal(over.reason, "exhausted");
});

test("budget alert levels: 80% warns once, 100% stops", () => {
  assert.equal(budgetAlertLevel({ spentCny: 1, reservedCny: 0 }), "not_approved");
  assert.equal(budgetAlertLevel({ approvedBudgetCny: 10, spentCny: 7.99, reservedCny: 0 }), "none");
  assert.equal(budgetAlertLevel({ approvedBudgetCny: 10, spentCny: 10 * BUDGET_WARN_RATIO, reservedCny: 0 }), "warn_80");
  assert.equal(budgetAlertLevel({ approvedBudgetCny: 10, spentCny: 9, reservedCny: 1 }), "exhausted");
});

test("minimumTopUpCny is the smallest top-up that unblocks the next run", () => {
  assert.equal(minimumTopUpCny(10, 4, 3), 0);
  assert.equal(minimumTopUpCny(10, 8, 3), 1);
  assert.equal(minimumTopUpCny(10, 10, 2.5), 2.5);
  assert.equal(minimumTopUpCny(10, 9.995, 2.5), 2.5);
  assert.equal(minimumTopUpCny(undefined, 0, 1), 1);
});

test("task and goal spend sums, and holds exclude settled/released", () => {
  const ledger = [
    entry({ id: "a", taskId: "t1", goalId: "g1", amountCny: 1.1 }),
    entry({ id: "b", taskId: "t1", goalId: "g1", amountCny: 2.2 }),
    entry({ id: "c", taskId: "t2", goalId: "g1", amountCny: 3 }),
    entry({ id: "d", taskId: "t3", goalId: "g2", amountCny: 4 }),
  ];
  assert.equal(taskSpentCny(ledger, "t1"), 3.3);
  assert.equal(goalSpentCny(ledger, "g1"), 6.3);

  const holds = [
    reservation({ id: "h1", amountCny: 1.5 }),
    reservation({ id: "h2", amountCny: 2, settledAt: 5 }),
    reservation({ id: "h3", amountCny: 4, releasedAt: 6 }),
    reservation({ id: "h4", amountCny: 0.5 }),
  ];
  assert.equal(activeReservedCny(holds, "t1"), 2);
  assert.equal(activeReservedCny(holds, "other"), 0);
});

test("mergeLedgerEntry is idempotent by runId and backfills later recomputes", () => {
  const first = mergeLedgerEntry(undefined, {
    id: "r1",
    goalId: "g1",
    taskId: "t1",
    runId: "r1",
    role: "executor",
    amountCny: 1.234,
    priced: true,
    at: 100,
  });
  assert.equal(first.amountCny, 1.23);
  assert.equal(first.settledAt, 100);
  assert.equal(first.scope, "goal");
  assert.equal(first.unpriced, false);

  const recomputed = mergeLedgerEntry(first, {
    id: "whatever",
    goalId: "g1",
    taskId: "t1",
    runId: "r1",
    role: "executor",
    amountCny: 2.5,
    tokens: 1200,
    priced: true,
    at: 200,
  });
  assert.equal(recomputed.id, "r1");
  assert.equal(recomputed.amountCny, 2.5);
  assert.equal(recomputed.tokens, 1200);
  assert.equal(recomputed.settledAt, 100);
  assert.equal(recomputed.recomputedAt, 200);

  // no goal → system scope, unpriced flag flips
  const system = mergeLedgerEntry(undefined, {
    id: "r9",
    runId: "r9",
    role: "supervisor",
    amountCny: 0,
    priced: false,
    at: 5,
  });
  assert.equal(system.scope, "system");
  assert.equal(system.unpriced, true);
  assert.equal(system.goalId, undefined);
});

test("unpriced tasks cap by runs and tokens, not by money", () => {
  const entries = [
    entry({ id: "u1", unpriced: true, priced: false, tokens: 1000 }),
    entry({ id: "u2", unpriced: true, priced: false, tokens: 500 }),
    entry({ id: "p1", unpriced: false, tokens: 99999 }),
  ];
  const usage = unpricedUsage(entries);
  assert.deepEqual(usage, { runs: 2, tokens: 1500 });
  assert.equal(unpricedCapExceeded(usage), false);
  assert.equal(unpricedCapExceeded(usage, { maxRuns: 2 }), true);
  assert.equal(unpricedCapExceeded(usage, { maxTokens: 1500 }), true);
});

test("executorRunBudget combines spend, holds and next reserve", () => {
  const task: Pick<GoalTask, "id" | "approvedBudgetCny"> = { id: "t1", approvedBudgetCny: 10 };
  const ledger = [entry({ amountCny: 4 })];
  const holds = [reservation({ amountCny: 0 })];
  const result = executorRunBudget({ task, estimatedRuns: 5, ledger, reservations: holds });
  // reserveNext = max(1, 10/5) = 2; 4 + 0 + 2 = 6 ≤ 10
  assert.equal(result.spentCny, 4);
  assert.equal(result.reserveNextCny, 2);
  assert.equal(result.check.ok, true);
  assert.equal(result.check.remainingCny, 4);
  assert.equal(result.level, "none");

  const spentUp = executorRunBudget({
    task,
    estimatedRuns: 5,
    ledger: [entry({ amountCny: 7 }), entry({ id: "r2", amountCny: 1 })],
    reservations: holds,
  });
  // 8 + 2 = 10 fits exactly; the level (spent + held = 8) is the 80% warning
  assert.equal(spentUp.check.ok, true);
  assert.equal(spentUp.level, "warn_80");

  const noCap = executorRunBudget({
    task: { id: "t1" },
    estimatedRuns: 5,
    ledger: [],
    reservations: [],
  });
  assert.equal(noCap.check.ok, false);
  assert.equal(noCap.check.reason, "not_approved");
  assert.equal(noCap.level, "not_approved");
});
