import type { GoalBrief, GoalMetric, GoalPlan, PlannedAction } from "../contracts.ts";

export type GoalRuleIssue = { code: string; message: string };
export type GoalRuleCheck = { ok: boolean; issues: GoalRuleIssue[] };

const finiteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export type MetricBounds = { low: number; high: number };

/** A target is either a finite number or a `[low, high]` pair with low ≤ high. */
export function isValidTargetShape(target: number | [number, number]): boolean {
  if (typeof target === "number") return Number.isFinite(target);
  return (
    Array.isArray(target) &&
    target.length === 2 &&
    finiteNumber(target[0]) &&
    finiteNumber(target[1]) &&
    target[0] <= target[1]
  );
}

/** A metric's acceptable range; `undefined` when the direction/target pair is malformed. */
export function metricBounds(metric: Pick<GoalMetric, "direction" | "target">): MetricBounds | undefined {
  if (metric.direction === "range") {
    if (!Array.isArray(metric.target) || metric.target.length !== 2) return undefined;
    const [low, high] = metric.target;
    if (!finiteNumber(low) || !finiteNumber(high) || low > high) return undefined;
    return { low, high };
  }
  if (!finiteNumber(metric.target)) return undefined;
  if (metric.direction === "gte") return { low: metric.target, high: Number.POSITIVE_INFINITY };
  if (metric.direction === "lte") return { low: Number.NEGATIVE_INFINITY, high: metric.target };
  if (metric.direction === "eq") return { low: metric.target, high: metric.target };
  return undefined;
}

/**
 * True when an objective target is at least as strict as the brief's: `≥ 50` may become `≥ 55`
 * but never `≥ 30`, `≤ 20` may become `≤ 10` but never `≤ 30`, a range may shrink but never widen.
 * Weakening a metric is a scope change: go back to the brief and have the user confirm a new version.
 */
export function isTargetAtLeastAsStrict(
  brief: Pick<GoalMetric, "direction" | "target">,
  target: number | [number, number],
): boolean {
  const briefBounds = metricBounds(brief);
  const candidateBounds = metricBounds({ direction: brief.direction, target });
  if (!briefBounds || !candidateBounds) return false;
  return candidateBounds.low >= briefBounds.low && candidateBounds.high <= briefBounds.high;
}

/** Whitespace-normalized measure text; the plan must quote the brief's measure verbatim. */
export function normalizeMeasure(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** The brief the supervisor proposes must already be confirmable: at least one valid measure. */
export function validateBriefProposal(brief: Pick<GoalBrief, "summary" | "metrics" | "acceptance">): GoalRuleCheck {
  const issues: GoalRuleIssue[] = [];
  if (!hasText(brief.summary)) issues.push({ code: "summary", message: "实施方案需要一句话总结。" });
  if (!hasText(brief.acceptance)) issues.push({ code: "acceptance", message: "实施方案需要写明怎么算达成。" });
  if (!brief.metrics.length) {
    issues.push({ code: "metrics", message: "实施方案至少需要一条可量化的指标。" });
  }
  const seen = new Set<string>();
  brief.metrics.forEach((metric, index) => {
    const label = metric.name || `第 ${index + 1} 条指标`;
    if (!hasText(metric.id) || seen.has(metric.id)) {
      issues.push({ code: "metric_id", message: `${label}缺少唯一 id。` });
    } else {
      seen.add(metric.id);
    }
    if (!hasText(metric.name)) issues.push({ code: "metric_name", message: `第 ${index + 1} 条指标缺少名称。` });
    if (!hasText(metric.measure)) issues.push({ code: "metric_measure", message: `${label}缺少测法。` });
    if (!metricBounds(metric)) issues.push({ code: "metric_target", message: `${label}的目标值或方向不合法。` });
  });
  return { ok: issues.length === 0, issues };
}

function checkAction(action: PlannedAction, index: number, issues: GoalRuleIssue[]): void {
  const label = action.target || `第 ${index + 1} 个动作`;
  if (!hasText(action.id)) issues.push({ code: "action_id", message: `${label}缺少 id。` });
  if (!hasText(action.tool)) issues.push({ code: "action_tool", message: `${label}没写用什么工具。` });
  if (!hasText(action.target)) issues.push({ code: "action_target", message: `${label}缺少目标说明。` });
  if (!Array.isArray(action.canonicalTargets)) {
    issues.push({ code: "action_targets", message: `${label}缺少规范化后的目标路径。` });
  } else if (action.kind !== "network" && action.kind !== "other" && action.canonicalTargets.length === 0) {
    // Path-bound actions must name where they touch; network/other kinds are never proxied anyway.
    issues.push({ code: "action_targets", message: `${label}需要写明要动哪些路径。` });
  }
  if (!["read", "reversible", "irreversible", "system"].includes(action.risk)) {
    issues.push({ code: "action_risk", message: `${label}的风险级别不合法。` });
  }
}

/**
 * The three things every plan must have before the backend accepts it:
 * ① an action plan, ② a measurable final objective, ③ the full budget quote with its basis.
 */
export function validatePlanCompleteness(
  plan: Pick<GoalPlan, "what" | "objective" | "budget" | "risk" | "durationDays" | "actions">,
): GoalRuleCheck {
  const issues: GoalRuleIssue[] = [];
  if (!plan.what || !Array.isArray(plan.what.steps) || !plan.what.steps.filter(hasText).length) {
    issues.push({ code: "missing_steps", message: "方案缺少行动计划：至少要写清先做什么、再做什么。" });
  }
  if (!plan.what || !Array.isArray(plan.what.touches)) {
    issues.push({ code: "missing_touches", message: "方案缺少要动哪些东西（路径/应用/配置项）。" });
  }
  if (!plan.objective) {
    issues.push({ code: "missing_objective", message: "方案缺少可量化的最终目标。" });
  } else {
    if (!hasText(plan.objective.metricId)) {
      issues.push({ code: "objective_metric", message: "方案的最终目标没有引用实施方案里的某条指标。" });
    }
    if (!hasText(plan.objective.statement)) {
      issues.push({ code: "objective_statement", message: "方案的最终目标缺少一句话说明。" });
    }
    if (!hasText(plan.objective.measure)) {
      issues.push({ code: "missing_measure", message: "方案的最终目标缺少测法。" });
    }
    if (!hasText(plan.objective.howToProve)) {
      issues.push({ code: "missing_proof", message: "方案没有写明怎么证明达成（证据与复测方式）。" });
    }
    if (!isValidTargetShape(plan.objective.target)) {
      issues.push({ code: "objective_target", message: "方案的最终目标目标值不合法。" });
    }
  }
  if (!plan.budget) {
    issues.push({ code: "missing_budget", message: "方案缺少完成这件事所需的全部预算报价。" });
  } else {
    if (!finiteNumber(plan.budget.quotedCny) || plan.budget.quotedCny <= 0) {
      issues.push({ code: "budget_amount", message: "方案报价必须是大于 0 的金额。" });
    }
    if (!hasText(plan.budget.basis)) {
      issues.push({ code: "budget_basis", message: "方案报价必须写明依据（预计几轮、哪些模型或动作、为什么这么多）。" });
    }
    if (!Number.isInteger(plan.budget.estimatedRuns) || plan.budget.estimatedRuns < 1) {
      issues.push({ code: "budget_runs", message: "方案报价需要写明预计跑几轮（正整数）。" });
    }
  }
  if (!finiteNumber(plan.durationDays) || plan.durationDays < 1) {
    issues.push({ code: "duration", message: "方案需要写明期限（天）。" });
  }
  if (!plan.risk || !hasText(plan.risk.rollback)) {
    issues.push({ code: "missing_rollback", message: "方案需要写明风险与回滚办法。" });
  }
  if (!Array.isArray(plan.actions)) {
    issues.push({ code: "missing_actions", message: "方案需要列明动作清单（批准后按这张清单授权）。" });
  } else {
    plan.actions.forEach((action, index) => checkAction(action, index, issues));
  }
  return { ok: issues.length === 0, issues };
}

/**
 * A plan's objective must stay on the brief it was written for: same metric, verbatim measure,
 * and a target at least as strict. Loosening the target means a new brief version first.
 */
export function validatePlanAgainstBrief(
  brief: Pick<GoalBrief, "metrics">,
  objective: Pick<GoalPlan["objective"], "metricId" | "target" | "measure">,
): GoalRuleCheck {
  const issues: GoalRuleIssue[] = [];
  const metric = brief.metrics.find((item) => item.id === objective.metricId);
  if (!metric) {
    issues.push({ code: "metric_missing", message: "方案引用的指标不在实施方案里。" });
    return { ok: false, issues };
  }
  if (normalizeMeasure(objective.measure) !== normalizeMeasure(metric.measure)) {
    issues.push({ code: "measure_mismatch", message: "方案的测法与实施方案里同一指标的测法不一致。" });
  }
  if (!isTargetAtLeastAsStrict(metric, objective.target)) {
    issues.push({
      code: "target_weakened",
      message: "方案的目标值比实施方案更宽松；要放宽口径，请先改实施方案并让用户确认。",
    });
  }
  return { ok: issues.length === 0, issues };
}

/** Everything the backend checks before accepting a plan submission. */
export function validatePlanSubmission(
  brief: Pick<GoalBrief, "metrics"> | undefined,
  plan: Pick<GoalPlan, "what" | "objective" | "budget" | "risk" | "durationDays" | "actions">,
): GoalRuleCheck {
  const issues = [...validatePlanCompleteness(plan).issues];
  if (!brief) {
    issues.push({ code: "brief_missing", message: "这个目标还没有确认过的实施方案，不能接收方案。" });
  } else {
    issues.push(...validatePlanAgainstBrief(brief, plan.objective).issues);
  }
  return { ok: issues.length === 0, issues };
}
