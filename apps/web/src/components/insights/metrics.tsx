import type { ReactNode } from "react";
import type {
  InsightsMetrics,
  InsightsTokenSummary,
} from "../../../../../packages/workbench/src/contracts";
import {
  deltaCaption,
  formatCost,
  formatInteger,
  formatPercent,
  formatSampleDuration,
  formatTokens,
} from "../../lib/insights-format";
import { InfoTooltip } from "../InfoTooltip";

type Card = {
  key: string;
  label: string;
  value: string;
  sub: ReactNode;
  hint?: string;
  delta?: string;
};

function buildCards(
  metrics: InsightsMetrics,
  previous: InsightsMetrics,
  compare: boolean,
  unassignedTokens?: InsightsTokenSummary,
): Card[] {
  const tokens = metrics.tokens;
  const prevTokens = previous.tokens;
  const unassigned = unassignedTokens ?? null;
  const tokenSub =
    tokens.total === 0 && tokens.calls === 0
      ? "暂无 token 记录"
      : `输入 ${formatTokens(tokens.input)} · 输出 ${formatTokens(tokens.output)} · 缓存 ${formatTokens(
          tokens.cacheRead + tokens.cacheWrite,
        )} · 费用 ${formatCost(tokens)}`;
  const tokenSubNode = (
    <>
      <span className="block">{tokenSub}</span>
      {unassigned ? (
        <span className="block">
          {unassigned.total > 0
            ? `未归属 ${formatTokens(unassigned.total)} · 费用 ${formatCost(unassigned)}`
            : "未归属 0（全部用量已归集到 Bot）"}
        </span>
      ) : null}
    </>
  );

  const runsParts = [`完成 ${metrics.completed}`, `失败 ${metrics.failed}`];
  if (metrics.cancelled > 0) runsParts.push(`取消 ${metrics.cancelled}`);
  if (metrics.interrupted > 0) runsParts.push(`中断 ${metrics.interrupted}`);
  if (metrics.active > 0) runsParts.push(`运行中 ${metrics.active}`);

  return [
    {
      key: "runs",
      label: "运行次数",
      value: formatInteger(metrics.runs),
      sub: (
        <>
          <span className="block">{runsParts.join(" · ")}</span>
          {metrics.retries > 0 ? (
            <span className="block">重试 {metrics.retries} 次（推导口径）</span>
          ) : null}
        </>
      ),
      ...(compare ? { delta: deltaCaption(metrics.runs, previous.runs) } : {}),
    },
    {
      key: "successRate",
      label: "成功率",
      value: formatPercent(metrics.successRate),
      sub: `取消 ${metrics.cancelled} · 中断 ${metrics.interrupted} 不计入成功率`,
      hint: "成功率 = 完成 ÷（完成 + 失败）。取消、中断和运行中的任务不计入分母。",
      ...(compare
        ? { delta: deltaCaption(metrics.successRate, previous.successRate, "ratio") }
        : {}),
    },
    {
      key: "firstResponse",
      label: "首响时间",
      value: formatSampleDuration(metrics.firstResponseSamples, metrics.firstResponseP50Ms),
      sub: `中位时间 · ${metrics.firstResponseSamples} 个样本`,
      hint: "用户发出消息到 Bot 首个回复（或首个工具动作）出现的中位时间；没有提交记录的任务不计入。",
      ...(compare
        ? { delta: deltaCaption(metrics.firstResponseP50Ms, previous.firstResponseP50Ms) }
        : {}),
    },
    {
      key: "p50",
      label: "典型耗时 P50",
      value: formatSampleDuration(metrics.durationSamples, metrics.durationP50Ms),
      sub: `中位耗时 · ${metrics.durationSamples} 个样本`,
      hint: "一半运行的耗时比它短。",
      ...(compare ? { delta: deltaCaption(metrics.durationP50Ms, previous.durationP50Ms) } : {}),
    },
    {
      key: "p90",
      label: "偏慢耗时 P90",
      value: formatSampleDuration(metrics.durationSamples, metrics.durationP90Ms),
      sub: `偏慢线 · ${metrics.durationSamples} 个样本`,
      hint: "90% 的运行在这段时间内完成，少数长任务会拉高它。",
      ...(compare ? { delta: deltaCaption(metrics.durationP90Ms, previous.durationP90Ms) } : {}),
    },
    {
      key: "tokens",
      label: "Token 与费用",
      value: formatTokens(tokens.total),
      sub: tokenSubNode,
      hint: "Token 由模型用量记录按本机日期与 Bot 汇总；对应不上现有 Bot 的部分单列为「未归属」，不计入合计。模型未返回金额时显示「未计价」。",
      ...(compare ? { delta: deltaCaption(tokens.total, prevTokens.total) } : {}),
    },
  ];
}

export function MetricCards({
  metrics,
  previous,
  compare,
  unassignedTokens,
}: {
  metrics: InsightsMetrics;
  previous: InsightsMetrics;
  compare: boolean;
  unassignedTokens?: InsightsTokenSummary;
}) {
  const cards = buildCards(metrics, previous, compare, unassignedTokens);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {cards.map((card) => (
        <div
          key={card.key}
          className="min-w-0 rounded-xl border border-border bg-card p-4"
          data-metric={card.key}
        >
          <div className="flex items-center gap-0.5 text-xs text-muted-foreground">
            <span>{card.label}</span>
            {card.hint ? <InfoTooltip label={card.label}>{card.hint}</InfoTooltip> : null}
          </div>
          <div className="mt-1 break-words text-xl font-semibold tabular-nums">{card.value}</div>
          <div className="mt-1 break-words text-[11px] leading-relaxed text-muted-foreground">
            {card.sub}
          </div>
          {card.delta ? (
            <div className="mt-1.5 text-[11px] tabular-nums text-faint-foreground">
              {card.delta}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
