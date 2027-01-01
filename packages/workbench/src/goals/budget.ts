import type { GoalLedgerEntry, GoalReservation, GoalTask } from "../contracts.ts";

/** Fixed estimate held before a supervisor turn; configurable at the call site, this is the default. */
export const SUPERVISOR_RESERVE_CNY = 0.5;
/** Executor never holds less than this, so a tiny quote cannot spin free runs. */
export const MIN_EXECUTOR_RESERVE_CNY = 1;
/** Unpriced tasks (model without a configured price) are capped by turns and tokens, not by money. */
export const UNPRICED_MAX_RUNS = 20;
export const UNPRICED_MAX_TOKENS = 2_000_000;
export const BUDGET_WARN_RATIO = 0.8;

const cents = (value: number): number => Math.round(value * 100) / 100;

export function taskSpentCny(entries: readonly GoalLedgerEntry[], taskId: string): number {
  return cents(
    entries.filter((entry) => entry.taskId === taskId).reduce((sum, entry) => sum + entry.amountCny, 0),
  );
}

export function goalSpentCny(entries: readonly GoalLedgerEntry[], goalId: string): number {
  return cents(
    entries.filter((entry) => entry.goalId === goalId).reduce((sum, entry) => sum + entry.amountCny, 0),
  );
}

/** Holds still in flight for a task: neither settled nor released. */
export function activeReservedCny(reservations: readonly GoalReservation[], taskId: string): number {
  return cents(
    reservations
      .filter((hold) => hold.taskId === taskId && hold.settledAt === undefined && hold.releasedAt === undefined)
      .reduce((sum, hold) => sum + hold.amountCny, 0),
  );
}

/**
 * Fixed pre-authorization estimate: supervisor turns cost a flat hold; executor runs reserve
 * `max(¥1, approved cap ÷ estimated runs)` so the sum of all planned runs stays within the cap.
 */
export function estimateReserveCny(
  role: "supervisor" | "executor",
  approvedBudgetCny: number,
  estimatedRuns: number,
): number {
  if (role === "supervisor") return SUPERVISOR_RESERVE_CNY;
  const runs = Number.isFinite(estimatedRuns) && estimatedRuns >= 1 ? Math.floor(estimatedRuns) : 1;
  return cents(Math.max(MIN_EXECUTOR_RESERVE_CNY, approvedBudgetCny / runs));
}

export type RunBudgetCheck = {
  ok: boolean;
  usedCny: number;
  remainingCny: number;
  reason?: "not_approved" | "exhausted";
};

/** Hard gate: spent + reserved + the next hold must fit under the task's approved cap. */
export function evaluateRunBudget(input: {
  approvedBudgetCny?: number;
  spentCny: number;
  reservedCny: number;
  reserveNextCny: number;
}): RunBudgetCheck {
  const usedCny = cents(input.spentCny + input.reservedCny + input.reserveNextCny);
  if (input.approvedBudgetCny === undefined || !Number.isFinite(input.approvedBudgetCny)) {
    return { ok: false, usedCny, remainingCny: 0, reason: "not_approved" };
  }
  const remainingCny = cents(input.approvedBudgetCny - usedCny);
  if (usedCny > input.approvedBudgetCny + 1e-9) {
    return { ok: false, usedCny, remainingCny, reason: "exhausted" };
  }
  return { ok: true, usedCny, remainingCny };
}

export type BudgetAlertLevel = "not_approved" | "none" | "warn_80" | "exhausted";

/** Where a task stands against its cap: 80% once (for the group notice), 100% stops the task. */
export function budgetAlertLevel(input: {
  approvedBudgetCny?: number;
  spentCny: number;
  reservedCny: number;
}): BudgetAlertLevel {
  if (input.approvedBudgetCny === undefined || input.approvedBudgetCny <= 0) return "not_approved";
  const used = input.spentCny + input.reservedCny;
  if (used >= input.approvedBudgetCny - 1e-9) return "exhausted";
  if (used >= input.approvedBudgetCny * BUDGET_WARN_RATIO - 1e-9) return "warn_80";
  return "none";
}

/**
 * Smallest top-up that actually lets the task continue: enough for the money already spent plus
 * one more run's hold. Anything below this would block again immediately.
 */
export function minimumTopUpCny(
  approvedBudgetCny: number | undefined,
  spentCny: number,
  nextReserveCny: number,
): number {
  const cap = approvedBudgetCny ?? 0;
  const needed = spentCny + nextReserveCny - cap;
  if (needed <= 0) return 0;
  return Math.ceil(needed * 100 - 1e-9) / 100;
}

export type RunUsage = {
  id: string;
  goalId?: string;
  taskId?: string;
  runId: string;
  role: "supervisor" | "executor";
  amountCny: number;
  tokens?: number;
  calls?: number;
  /** Whether the models used by this run have a configured price. */
  priced: boolean;
  at: number;
};

/**
 * Idempotent ledger upsert keyed by run id: the first settle stamps `settledAt`, and a later
 * recompute (once the insights cost is readable) updates the amounts of the same row.
 */
export function mergeLedgerEntry(existing: GoalLedgerEntry | undefined, usage: RunUsage): GoalLedgerEntry {
  const amountCny = cents(Math.max(0, usage.amountCny));
  const base = existing ?? {
    id: usage.id,
    ...(usage.goalId !== undefined ? { goalId: usage.goalId } : {}),
    scope: usage.goalId ? ("goal" as const) : ("system" as const),
    ...(usage.taskId !== undefined ? { taskId: usage.taskId } : {}),
    runId: usage.runId,
    role: usage.role,
    amountCny,
    priced: usage.priced,
    unpriced: !usage.priced,
    settledAt: usage.at,
    at: usage.at,
  };
  if (!existing) return base;
  return {
    ...existing,
    ...(usage.goalId !== undefined ? { goalId: usage.goalId, scope: "goal" as const } : {}),
    ...(usage.taskId !== undefined ? { taskId: usage.taskId } : {}),
    role: usage.role,
    amountCny,
    ...(usage.tokens !== undefined ? { tokens: usage.tokens } : {}),
    ...(usage.calls !== undefined ? { calls: usage.calls } : {}),
    priced: usage.priced,
    unpriced: !usage.priced,
    recomputedAt: usage.at,
  };
}

export function unpricedUsage(entries: readonly GoalLedgerEntry[]): { runs: number; tokens: number } {
  let runs = 0;
  let tokens = 0;
  for (const entry of entries) {
    if (!entry.unpriced) continue;
    runs += 1;
    tokens += entry.tokens ?? 0;
  }
  return { runs, tokens };
}

/** Unpriced runs never reach a money percentage; they stop on turns or tokens instead. */
export function unpricedCapExceeded(
  usage: { runs: number; tokens: number },
  caps: { maxRuns?: number; maxTokens?: number } = {},
): boolean {
  return usage.runs >= (caps.maxRuns ?? UNPRICED_MAX_RUNS) || usage.tokens >= (caps.maxTokens ?? UNPRICED_MAX_TOKENS);
}

/** Everything the guard needs to decide whether one more executor run fits under the cap. */
export function executorRunBudget(input: {
  task: Pick<GoalTask, "id" | "approvedBudgetCny">;
  estimatedRuns: number;
  ledger: readonly GoalLedgerEntry[];
  reservations: readonly GoalReservation[];
}): {
  spentCny: number;
  reservedCny: number;
  reserveNextCny: number;
  check: RunBudgetCheck;
  level: BudgetAlertLevel;
} {
  const spentCny = taskSpentCny(input.ledger, input.task.id);
  const reservedCny = activeReservedCny(input.reservations, input.task.id);
  const approved = input.task.approvedBudgetCny;
  const reserveNextCny = estimateReserveCny("executor", approved ?? 0, input.estimatedRuns);
  const check = evaluateRunBudget({
    ...(approved !== undefined ? { approvedBudgetCny: approved } : {}),
    spentCny,
    reservedCny,
    reserveNextCny,
  });
  const level = budgetAlertLevel({
    ...(approved !== undefined ? { approvedBudgetCny: approved } : {}),
    spentCny,
    reservedCny,
  });
  return { spentCny, reservedCny, reserveNextCny, check, level };
}
