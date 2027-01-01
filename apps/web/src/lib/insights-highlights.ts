import { t } from "@lingui/core/macro";
import type { InsightsSummary } from "../../../../packages/workbench/src/contracts";
import {
  formatDelta,
  formatInteger,
  formatPercent,
  formatSpeedNumber,
  formatTokens,
} from "./insights-format";

export type PeriodHighlightAction =
  | { kind: "tab"; tab: "tasks" | "tokens" | "tools" }
  | { kind: "bot"; botId: string };

export type PeriodHighlight = {
  key: "speed" | "risk" | "spend";
  label: string;
  value: string;
  detail: string;
  actionLabel: string | null;
  action: PeriodHighlightAction | null;
};

/** Same minimum the board uses before it trusts a median (see shared MIN_SAMPLES). */
const MIN_SPEED_SAMPLES = 3;

/**
 * Deterministic "本期要点": the one or two takeaways a reader should leave the
 * overview with, plus where to look next. Pure so the wording can be tested
 * without rendering the whole board.
 */
export function periodHighlights(
  summary: InsightsSummary,
  options: { compare: boolean },
): PeriodHighlight[] {
  const highlights: PeriodHighlight[] = [];
  const bots = summary.breakdown.filter((row) => row.kind === "bot");

  const speedRows = bots.filter(
    (row) =>
      row.runSpeed.n >= MIN_SPEED_SAMPLES && row.runSpeed.p50 !== null && row.runSpeed.p50 > 0,
  );
  if (speedRows.length > 0) {
    const ranked = [...speedRows].sort((a, b) => (b.runSpeed.p50 ?? 0) - (a.runSpeed.p50 ?? 0));
    const fastest = ranked[0]!;
    const slowest = ranked[ranked.length - 1]!;
    const fastestSpeed = formatSpeedNumber(fastest.runSpeed.p50);
    const samples = formatInteger(fastest.runSpeed.n);
    const slowestName = slowest.name;
    const slowestSpeed = formatSpeedNumber(slowest.runSpeed.p50);
    const rankedCount = formatInteger(ranked.length);
    highlights.push({
      key: "speed",
      label: t`Fastest bot · median turn throughput`,
      value: t`${fastest.name} · ${fastestSpeed} Tok/S`,
      detail:
        slowest.id === fastest.id
          ? t`Based on ${samples} completed runs`
          : t`Slowest: ${slowestName} · ${slowestSpeed} Tok/S (${rankedCount} bots with enough samples)`,
      actionLabel: t`View bot`,
      action: { kind: "bot", botId: fastest.botId },
    });
  }

  const riskiest = bots
    .filter((row) => row.metrics.failed > 0)
    .sort((a, b) => b.metrics.failed - a.metrics.failed)[0];
  if (riskiest) {
    const failedCount = formatInteger(riskiest.metrics.failed);
    const successRate = formatPercent(riskiest.metrics.successRate);
    const runCount = formatInteger(riskiest.metrics.runs);
    highlights.push({
      key: "risk",
      label: t`Worth a look · most failures`,
      value: t`${riskiest.name} · ${failedCount} failures`,
      detail: t`${successRate} success rate · ${runCount} runs`,
      actionLabel: t`View bot`,
      action: { kind: "bot", botId: riskiest.botId },
    });
  } else if (summary.metrics.runs > 0) {
    const runCount = formatInteger(summary.metrics.runs);
    highlights.push({
      key: "risk",
      label: t`Worth a look`,
      value: t`No failed runs in this range`,
      detail: t`${runCount} runs`,
      actionLabel: null,
      action: null,
    });
  }

  const tokens = summary.metrics.tokens.total;
  if (tokens > 0) {
    const delta = options.compare ? formatDelta(tokens, summary.previous.tokens.total) : null;
    const perRun = formatTokens(Math.round(tokens / summary.metrics.runs));
    highlights.push({
      key: "spend",
      label: t`Token spend`,
      value: formatTokens(tokens),
      detail: delta
        ? t`${delta.text} · estimated cost is under Token & cost`
        : summary.metrics.runs > 0
          ? t`${perRun} tokens per run on average`
          : t`Estimated cost is under Token & cost`,
      actionLabel: t`View Token & cost`,
      action: { kind: "tab", tab: "tokens" },
    });
  }

  return highlights;
}
