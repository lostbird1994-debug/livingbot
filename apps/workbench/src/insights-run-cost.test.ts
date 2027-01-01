import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { InsightsWorld } from "./insights.ts";
import { pricedModelIds, runCostTotals } from "./insights-run-cost.ts";

function world(runModels: unknown[]): InsightsWorld {
  return { kernel: { runModels } } as unknown as InsightsWorld;
}

test("pricedModelIds reads explicit cost entries from kernel config", () => {
  const dir = mkdtempSync(join(tmpdir(), "lb-prices-"));
  try {
    const configPath = join(dir, "kernel-config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        models: {
          providers: {
            local: { models: [{ id: "paid", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }] },
            free: { models: [{ id: "zero", cost: 0 }, { id: "unknown" }] },
          },
        },
      }),
    );
    const ids = pricedModelIds(configPath);
    assert.ok(ids.has("paid"));
    assert.ok(ids.has("local/paid"));
    assert.ok(ids.has("zero"));
    assert.ok(ids.has("free/zero"));
    assert.equal(ids.has("unknown"), false);
    assert.equal(pricedModelIds(join(dir, "missing.json")).size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runCostTotals sums slices per run and marks runs with any unpriced model unpriced", () => {
  const priced = new Set(["local/paid", "paid", "local/free"]);
  const totals = runCostTotals(
    world([
      { runId: "r1", model: "local/paid", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 1000, calls: 2, cost: 1.25 },
      { runId: "r1", model: "paid", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 500, calls: 1, cost: 0.5 },
      { runId: "r2", model: "local/free", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 800, calls: 3, cost: 0 },
      { runId: "r3", model: "local/paid", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 700, calls: 1, cost: 0.7 },
      { runId: "r3", model: "mystery", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 300, calls: 1, cost: 0 },
    ]),
    priced,
  );
  assert.deepEqual(totals.get("r1"), {
    amountCny: 1.75,
    tokens: 1500,
    calls: 3,
    priced: true,
    models: ["local/paid", "paid"],
  });
  // An explicitly free local model is still priced with zero cost.
  assert.deepEqual(totals.get("r2"), {
    amountCny: 0,
    tokens: 800,
    calls: 3,
    priced: true,
    models: ["local/free"],
  });
  const mixed = totals.get("r3");
  assert.equal(mixed?.priced, false);
  assert.equal(mixed?.tokens, 1000);
  assert.equal(mixed?.calls, 2);
  assert.equal(mixed?.amountCny, 0.7);
});
