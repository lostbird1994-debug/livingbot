/**
 * Per-run cost read for the goal ledger backfill. The insights dashboard itself is unchanged:
 * this only extracts one run's model usage from the same kernel snapshot and decides whether
 * the models used have a configured price.
 */
import { existsSync, readFileSync } from "node:fs";
import type { InsightsWorld } from "./insights.ts";
import { runModelsByRun } from "./insights.ts";

export type RunCostTotals = {
  /** Sum of `usage.cost.total` across the run's model slices (already CNY, same as the dashboard). */
  amountCny: number;
  tokens: number;
  calls: number;
  /** True only when every model used by the run has an explicit price in kernel-config.json. */
  priced: boolean;
  models: string[];
};

type KernelConfigShape = {
  models?: {
    providers?: Record<string, { models?: Array<{ id?: unknown; cost?: unknown }> }>;
  };
};

/**
 * Model ids that carry an explicit price entry. A local free model explicitly marked with a
 * zero price is still "priced"; a missing `cost` key means unpriced.
 */
export function pricedModelIds(configPath: string | undefined): Set<string> {
  const ids = new Set<string>();
  if (!configPath || !existsSync(configPath)) return ids;
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8")) as KernelConfigShape;
    for (const [provider, entry] of Object.entries(config.models?.providers ?? {})) {
      for (const model of entry?.models ?? []) {
        if (typeof model?.id !== "string" || !model.id) continue;
        if (model.cost === undefined || model.cost === null) continue;
        ids.add(model.id);
        ids.add(`${provider}/${model.id}`);
      }
    }
  } catch {
    // Unreadable config: nothing counts as priced, so affected runs stay flagged as unpriced.
  }
  return ids;
}

/** Sum each run's model slices into the ledger shape. Runs with no usage rows are absent. */
export function runCostTotals(
  world: InsightsWorld,
  pricedModels: ReadonlySet<string>,
): Map<string, RunCostTotals> {
  const out = new Map<string, RunCostTotals>();
  for (const [runId, slices] of runModelsByRun(world)) {
    let amountCny = 0;
    let tokens = 0;
    let calls = 0;
    const models: string[] = [];
    let priced = slices.length > 0;
    for (const slice of slices) {
      amountCny += slice.usage.cost;
      tokens += slice.usage.total;
      calls += slice.usage.calls;
      models.push(slice.model);
      const bare = slice.model.includes("/") ? slice.model.slice(slice.model.indexOf("/") + 1) : slice.model;
      if (!pricedModels.has(slice.model) && !pricedModels.has(bare)) priced = false;
    }
    out.set(runId, {
      amountCny: Math.round(amountCny * 100) / 100,
      tokens,
      calls,
      priced,
      models,
    });
  }
  return out;
}
