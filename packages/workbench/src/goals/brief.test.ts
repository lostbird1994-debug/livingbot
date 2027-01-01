import assert from "node:assert/strict";
import test from "node:test";
import type { GoalBrief, GoalMetric, GoalPlan } from "../contracts.ts";
import {
  isTargetAtLeastAsStrict,
  normalizeMeasure,
  validateBriefProposal,
  validatePlanAgainstBrief,
  validatePlanCompleteness,
  validatePlanSubmission,
} from "./brief.ts";

function metric(overrides: Partial<GoalMetric> = {}): GoalMetric {
  return {
    id: "m1",
    name: "月访问量",
    unit: "次",
    direction: "gte",
    target: 1000,
    measure: "统计工具里最近 30 天的访问量",
    ...overrides,
  };
}

function action(overrides: Partial<GoalPlan["actions"][number]> = {}): GoalPlan["actions"][number] {
  return {
    id: "a1",
    tool: "exec",
    kind: "update",
    target: "~/notes",
    canonicalTargets: ["/Users/me/notes"],
    risk: "reversible",
    ...overrides,
  };
}

function plan(overrides: Partial<GoalPlan> = {}): GoalPlan {
  return {
    id: "p1",
    goalId: "g1",
    taskId: "t1",
    authorBotId: "bot-exec",
    version: 1,
    checkpoints: [],
    stopAndAsk: [],
    status: "pending_user",
    what: { steps: ["先备份", "再更新配置"], touches: ["~/notes"] },
    objective: {
      metricId: "m1",
      statement: "月访问量达到 1000",
      measure: "统计工具里最近 30 天的访问量",
      target: 1000,
      howToProve: "截图统计工具读数并复测",
    },
    budget: { quotedCny: 12, basis: "预计 6 轮，每轮 2 元", estimatedRuns: 6 },
    durationDays: 3,
    risk: { reversible: true, backups: ["~/notes-backup"], rollback: "从备份恢复" },
    actions: [action()],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

test("isTargetAtLeastAsStrict: gte/lte/range/eq directions", () => {
  assert.equal(isTargetAtLeastAsStrict({ direction: "gte", target: 100 }, 100), true);
  assert.equal(isTargetAtLeastAsStrict({ direction: "gte", target: 100 }, 120), true);
  assert.equal(isTargetAtLeastAsStrict({ direction: "gte", target: 100 }, 80), false);
  assert.equal(isTargetAtLeastAsStrict({ direction: "lte", target: 50 }, 40), true);
  assert.equal(isTargetAtLeastAsStrict({ direction: "lte", target: 50 }, 60), false);
  assert.equal(isTargetAtLeastAsStrict({ direction: "eq", target: 50 }, 50), true);
  assert.equal(isTargetAtLeastAsStrict({ direction: "eq", target: 50 }, 51), false);
  // range [10,20]: shrinking is stricter, widening or shifting is not.
  assert.equal(isTargetAtLeastAsStrict({ direction: "range", target: [10, 20] }, [12, 18]), true);
  assert.equal(isTargetAtLeastAsStrict({ direction: "range", target: [10, 20] }, [10, 20]), true);
  assert.equal(isTargetAtLeastAsStrict({ direction: "range", target: [10, 20] }, [5, 20]), false);
  assert.equal(isTargetAtLeastAsStrict({ direction: "range", target: [10, 20] }, [10, 25]), false);
  // malformed candidate shapes are rejected
  assert.equal(isTargetAtLeastAsStrict({ direction: "gte", target: 100 }, [100, 101]), false);
  assert.equal(isTargetAtLeastAsStrict({ direction: "range", target: [10, 20] }, 15), false);
});

test("normalizeMeasure collapses whitespace", () => {
  assert.equal(normalizeMeasure("  统计  最近 30 天\n访问量 "), "统计 最近 30 天 访问量");
});

test("validateBriefProposal requires summary, acceptance and at least one valid metric", () => {
  const ok = validateBriefProposal({
    summary: "把网站月访问量做上去",
    metrics: [metric()],
    acceptance: "读数连续两天达标",
  });
  assert.equal(ok.ok, true);

  const empty = validateBriefProposal({ summary: " ", metrics: [], acceptance: "" });
  assert.equal(empty.ok, false);
  assert.deepEqual(
    empty.issues.map((issue) => issue.code).sort(),
    ["acceptance", "metrics", "summary"],
  );

  const badMetric = validateBriefProposal({
    summary: "s",
    metrics: [metric({ id: "m1", direction: "range", target: [30, 10] })],
    acceptance: "a",
  });
  assert.equal(badMetric.ok, false);
  assert.ok(badMetric.issues.some((issue) => issue.code === "metric_target"));

  const dup = validateBriefProposal({
    summary: "s",
    metrics: [metric({ id: "m1" }), metric({ id: "m1" })],
    acceptance: "a",
  });
  assert.ok(dup.issues.some((issue) => issue.code === "metric_id"));
});

test("validatePlanCompleteness needs the three essentials: what, objective, budget", () => {
  assert.equal(validatePlanCompleteness(plan()).ok, true);

  const noBudget = validatePlanCompleteness(plan({ budget: undefined as never }));
  assert.ok(noBudget.issues.some((issue) => issue.code === "missing_budget"));

  const badBudget = validatePlanCompleteness(
    plan({ budget: { quotedCny: 0, basis: " ", estimatedRuns: 0 } }),
  );
  const codes = badBudget.issues.map((issue) => issue.code);
  assert.ok(codes.includes("budget_amount"));
  assert.ok(codes.includes("budget_basis"));
  assert.ok(codes.includes("budget_runs"));

  const noSteps = validatePlanCompleteness(plan({ what: { steps: [], touches: ["~/x"] } }));
  assert.ok(noSteps.issues.some((issue) => issue.code === "missing_steps"));

  const noObjective = validatePlanCompleteness(plan({ objective: undefined as never }));
  assert.ok(noObjective.issues.some((issue) => issue.code === "missing_objective"));

  const noRollback = validatePlanCompleteness(plan({ risk: { reversible: true, backups: [], rollback: "" } }));
  assert.ok(noRollback.issues.some((issue) => issue.code === "missing_rollback"));

  const noTargets = validatePlanCompleteness(plan({ actions: [action({ canonicalTargets: [] })] }));
  assert.ok(noTargets.issues.some((issue) => issue.code === "action_targets"));

  // network actions do not need paths (they are never proxied)
  const networkAction = validatePlanCompleteness(
    plan({ actions: [action({ kind: "network", canonicalTargets: [] })] }),
  );
  assert.equal(networkAction.ok, true);

  const badShape = validatePlanCompleteness(
    plan({ objective: { ...plan().objective, target: [1, 2, 3] as never } }),
  );
  assert.ok(badShape.issues.some((issue) => issue.code === "objective_target"));
});

test("validatePlanAgainstBrief enforces measure verbatim and no target weakening", () => {
  const brief = { metrics: [metric({ direction: "gte", target: 100 })] };

  const ok = validatePlanAgainstBrief(brief, {
    metricId: "m1",
    target: 120,
    measure: "统计工具里最近  30 天的访问量",
  });
  assert.equal(ok.ok, true);

  const weakened = validatePlanAgainstBrief(brief, {
    metricId: "m1",
    target: 80,
    measure: "统计工具里最近 30 天的访问量",
  });
  assert.ok(weakened.issues.some((issue) => issue.code === "target_weakened"));

  const wrongMeasure = validatePlanAgainstBrief(brief, {
    metricId: "m1",
    target: 120,
    measure: "自己估计的访问量",
  });
  assert.ok(wrongMeasure.issues.some((issue) => issue.code === "measure_mismatch"));

  const missing = validatePlanAgainstBrief(brief, {
    metricId: "nope",
    target: 120,
    measure: "统计工具里最近 30 天的访问量",
  });
  assert.ok(missing.issues.some((issue) => issue.code === "metric_missing"));
});

test("validatePlanSubmission fails when there is no confirmed brief", () => {
  const missing = validatePlanSubmission(undefined, plan());
  assert.equal(missing.ok, false);
  assert.ok(missing.issues.some((issue) => issue.code === "brief_missing"));

  const brief: Pick<GoalBrief, "metrics"> = { metrics: [metric()] };
  assert.equal(validatePlanSubmission(brief, plan()).ok, true);
});
