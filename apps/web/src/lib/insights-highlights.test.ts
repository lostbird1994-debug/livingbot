import { describe, expect, it, vi } from "vitest";
import type { InsightsBreakdownRow, InsightsSummary } from "../../../../packages/workbench/src/contracts";
import { periodHighlights } from "./insights-highlights";

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));


function botRow(
  overrides: Partial<InsightsBreakdownRow> & { name: string; botId: string },
): InsightsBreakdownRow {
  return {
    kind: "bot",
    id: overrides.botId,
    botName: overrides.name,
    type: "chat",
    metrics: {
      runs: 10,
      completed: 10,
      failed: 0,
      cancelled: 0,
      interrupted: 0,
      active: 0,
      successRate: 1,
      durationSamples: 10,
      durationP50Ms: 1000,
      durationP90Ms: 2000,
      firstResponseSamples: 10,
      firstResponseP50Ms: 400,
      queueSamples: 0,
      queueP50Ms: null,
      toolCalls: 0,
      toolFailed: 0,
      retries: 0,
      tokens: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
        calls: 0,
        cost: 0,
        priced: false,
      },
      model: { calls: 0, failed: 0, durationP50Ms: null, ttfbP50Ms: null },
    },
    runSpeed: { p50: 40, p90: 50, n: 10 },
    ...overrides,
  };
}

function summaryWith(rows: InsightsBreakdownRow[], tokens = 0, previousTokens = 0): InsightsSummary {
  return {
    metrics: {
      runs: rows.reduce((sum, row) => sum + row.metrics.runs, 0),
      tokens: { total: tokens },
    },
    previous: { tokens: { total: previousTokens } },
    breakdown: rows,
  } as unknown as InsightsSummary;
}

describe("periodHighlights", () => {
  it("names the fastest bot and the slowest one as contrast", () => {
    const summary = summaryWith([
      botRow({ name: "快狐", botId: "a", runSpeed: { p50: 80, p90: 90, n: 20 } }),
      botRow({ name: "慢熊", botId: "b", runSpeed: { p50: 12, p90: 20, n: 8 } }),
    ]);
    const [speed] = periodHighlights(summary, { compare: false });
    expect(speed?.value).toBe("快狐 · 80.0 Tok/S");
    expect(speed?.detail).toContain("慢熊");
    expect(speed?.action).toEqual({ kind: "bot", botId: "a" });
  });

  it("flags the bot with the most failures and stays quiet about zero failures", () => {
    const risky = periodHighlights(
      summaryWith([
        botRow({ name: "稳当", botId: "a", metrics: { runs: 5, failed: 0, successRate: 1 } as never }),
        botRow({ name: "爱坏", botId: "b", metrics: { runs: 9, failed: 4, successRate: 0.55 } as never }),
      ]),
      { compare: false },
    ).find((entry) => entry.key === "risk");
    expect(risky?.value).toBe("爱坏 · 4 failures");
    expect(risky?.detail).toBe("55% success rate · 9 runs");

    const calm = periodHighlights(summaryWith([botRow({ name: "稳当", botId: "a" })]), {
      compare: false,
    }).find((entry) => entry.key === "risk");
    expect(calm?.value).toBe("No failed runs in this range");
    expect(calm?.action).toBeNull();
  });

  it("describes token spend against last period only when comparison is on", () => {
    const rows = [botRow({ name: "稳当", botId: "a" })];
    const compared = periodHighlights(summaryWith(rows, 20_000, 10_000), { compare: true }).find(
      (entry) => entry.key === "spend",
    );
    expect(compared?.value).toBe("20.0K");
    expect(compared?.detail).toContain("vs previous");
    expect(compared?.action).toEqual({ kind: "tab", tab: "tokens" });

    const plain = periodHighlights(summaryWith(rows, 20_000, 10_000), { compare: false }).find(
      (entry) => entry.key === "spend",
    );
    expect(plain?.detail).toBe("2.0K tokens per run on average");
  });
});
