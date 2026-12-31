import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type {
  InsightsSourceBucket,
  InsightsTokenDayPoint,
  InsightsTokensResponse,
} from "../../../../../../packages/workbench/src/contracts";
import {
  cacheHitRate,
  compositionShares,
  formatDateTime,
  formatDelta,
  formatDuration,
  formatExact,
  formatInteger,
  formatPercent,
  formatSampleSpeed,
  formatSpeedNumber,
  formatTokens,
  shortDay,
  sourceBucketLabel,
} from "../../../lib/insights-format";
import type { StatItem } from "../board";
import {
  Badge,
  BarList,
  BoardCard,
  BoardNotes,
  EmptyState,
  LegendChips,
  LineChart,
  Segmented,
  StackedBars,
  type StackedSeries,
  StatStrip,
  seriesColor,
  TOKEN_PART_COLORS,
  TooltipRow,
  TooltipTitle,
} from "../board";
import type { TabContext } from "./shared";
import { insightsParams, MetricCell, MiniStats, TabState, useInsightsData } from "./shared";

type Dim = "model" | "source" | "bot";
type TokenMetric = "total" | "input" | "output" | "cacheRead";
type ChartKind = "bars" | "lines";

const DIM_OPTIONS: { key: Dim; label: string }[] = [
  { key: "model", label: "模型" },
  { key: "source", label: "来源" },
  { key: "bot", label: "Bot" },
];

const METRIC_OPTIONS: { key: TokenMetric; label: string }[] = [
  { key: "total", label: "总量" },
  { key: "input", label: "输入" },
  { key: "output", label: "输出" },
  { key: "cacheRead", label: "缓存读" },
];

const CHART_OPTIONS: { key: ChartKind; label: string }[] = [
  { key: "bars", label: "堆叠柱" },
  { key: "lines", label: "折线" },
];

const SOURCE_COLORS: Record<InsightsSourceBucket, string> = {
  chat: "var(--board-series-1)",
  routine: "var(--board-series-2)",
  delegation: "var(--board-series-4)",
  other: "var(--board-series-3)",
  unassigned: "var(--board-series-5)",
};

export function TokensTab({ ctx }: { ctx: TabContext }) {
  const query = useInsightsData<InsightsTokensResponse>(
    ["insights", "tokens", ctx.from, ctx.to, ctx.botId ?? "", ctx.source],
    `/api/insights/tokens?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source)}`,
  );
  const tokens = query.data;
  return (
    <TabState query={query}>{tokens ? <TokensContent tokens={tokens} ctx={ctx} /> : null}</TabState>
  );
}

function peekDay(point: InsightsTokenDayPoint, dim: Dim, key: string, metric: TokenMetric): number {
  if (dim === "model") return point.models[key]?.[metric] ?? 0;
  if (dim === "source") return point.sources[key as InsightsSourceBucket]?.[metric] ?? 0;
  return point.bots[key]?.[metric] ?? 0;
}

function TokensContent({ tokens, ctx }: { tokens: InsightsTokensResponse; ctx: TabContext }) {
  const summary = tokens.summary;
  const previous = tokens.previous;
  const peak = useMemo(
    () =>
      tokens.series.reduce<InsightsTokenDayPoint | null>(
        (best, point) => (best === null || point.total > best.total ? point : best),
        null,
      ),
    [tokens.series],
  );
  const hitRate = cacheHitRate(summary.input, summary.cacheRead);
  const previousHitRate = cacheHitRate(previous.input, previous.cacheRead);
  const delta = (
    current: number | null | undefined,
    prev: number | null | undefined,
    options: { unit?: "value" | "ratio"; higherIsBetter?: boolean | null } = {},
  ) => (ctx.compare ? formatDelta(current, prev, options) : null);
  const speedCalls = tokens.speed.calls;
  const items: StatItem[] = [
    {
      key: "total",
      label: "Token 总量",
      value: formatTokens(summary.total),
      valueTitle: `${formatExact(summary.total)} Token`,
      sub: `模型调用 ${formatInteger(summary.calls)} 次`,
      delta: delta(summary.total, previous.total),
    },
    {
      key: "input",
      label: "输入 Token",
      value: formatTokens(summary.input),
      valueTitle: `${formatExact(summary.input)} Token`,
      sub: `占总量 ${formatPercent(summary.total > 0 ? summary.input / summary.total : null)}`,
      delta: delta(summary.input, previous.input),
    },
    {
      key: "cacheRead",
      label: "缓存读 Token",
      value: formatTokens(summary.cacheRead),
      valueTitle: `${formatExact(summary.cacheRead)} Token`,
      sub: `命中率 ${formatPercent(hitRate)}`,
      delta: delta(summary.cacheRead, previous.cacheRead),
    },
    {
      key: "output",
      label: "输出 Token",
      value: formatTokens(summary.output),
      valueTitle: `${formatExact(summary.output)} Token`,
      sub: `占总量 ${formatPercent(summary.total > 0 ? summary.output / summary.total : null)}`,
      delta: delta(summary.output, previous.output),
    },
    {
      key: "hitRate",
      label: "缓存命中率",
      value: formatPercent(hitRate),
      sub: "缓存读 ÷（输入 + 缓存读）",
      delta: delta(hitRate, previousHitRate, { unit: "ratio", higherIsBetter: true }),
    },
    {
      key: "calls",
      label: "模型调用次数",
      value: formatInteger(summary.calls),
      sub: "含所有已归属 Bot 的调用",
      delta: delta(summary.calls, previous.calls),
    },
    {
      key: "sessions",
      label: "活跃会话数",
      value: formatInteger(tokens.sessions),
      sub: "有 Token 消耗的会话",
    },
    {
      key: "peakDay",
      label: "峰值日",
      value: peak && peak.total > 0 ? formatTokens(peak.total) : "—",
      valueTitle:
        peak && peak.total > 0 ? `${peak.day}：${formatExact(peak.total)} Token` : undefined,
      sub: peak && peak.total > 0 ? shortDay(peak.day) : "所选区间没有消耗",
    },
    {
      key: "speed",
      label: "端到端 Tok/S 中位",
      value: speedCalls.hasData ? formatSampleSpeed(speedCalls.n, speedCalls.p50) : "—",
      sub: speedCalls.hasData
        ? `${formatInteger(speedCalls.n)} 次有效调用`
        : "自埋点上线后开始统计",
    },
  ];
  return (
    <div className="space-y-4">
      <StatStrip items={items} />

      <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="board-card flex min-w-0 flex-col justify-between gap-4 p-4 md:p-5">
          <div className="text-sm font-medium">费用</div>
          <div>
            <div
              className="font-semibold leading-none tracking-tight"
              style={{ fontSize: "clamp(24px, 2.6vw, 34px)" }}
            >
              未计价
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              模型未配置单价，本期只统计 Token；配好单价后这里会自动显示金额。
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              共 {formatInteger(summary.calls)} 次模型调用
            </p>
          </div>
        </aside>
        <SpeedSection tokens={tokens} compare={ctx.compare} />
      </div>

      <TokenTrendCard tokens={tokens} compare={ctx.compare} />

      <BoardCard
        title="模型榜"
        subtitle="按 Token 降序；未配置单价的模型只显示 Token"
        action={
          <span className="text-[11px] text-muted-foreground">
            合计 {formatTokens(summary.total)}
          </span>
        }
      >
        <BarList
          emptyText="所选区间没有模型用量"
          rows={tokens.byModel.map((row, index) => {
            const speedRow = tokens.speed.byModel.find((entry) => entry.model === row.key);
            const shares = compositionShares(
              row.slice.input,
              row.slice.cacheRead,
              row.slice.output,
            );
            const parts: { key: string; label: string; share: number; color: string }[] = [
              { key: "input", label: "输入", share: shares.input, color: TOKEN_PART_COLORS.input },
              {
                key: "cacheRead",
                label: "缓存读",
                share: shares.cacheRead,
                color: TOKEN_PART_COLORS.cacheRead,
              },
              {
                key: "output",
                label: "输出",
                share: shares.output,
                color: TOKEN_PART_COLORS.output,
              },
            ];
            return {
              key: row.key,
              label: row.label,
              value: row.slice.total,
              valueLabel: formatTokens(row.slice.total),
              share: row.share,
              color: seriesColor(index),
              title: `${row.label}：${formatExact(row.slice.total)} Token`,
              sublabel: `调用 ${formatInteger(row.slice.calls)} 次 · 端到端 Tok/S 中位 ${
                speedRow ? formatSampleSpeed(speedRow.calls, speedRow.p50) : "—"
              } · 输入 ${formatTokens(row.slice.input)} / 缓存读 ${formatTokens(
                row.slice.cacheRead,
              )} / 输出 ${formatTokens(row.slice.output)}`,
              trailing: <Badge title="模型未配置单价，本期只统计 Token">未计价</Badge>,
              footer: (
                <span
                  className="flex h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--board-track)" }}
                  aria-hidden="true"
                >
                  {parts.map((part) =>
                    part.share > 0 ? (
                      <span
                        key={part.key}
                        style={{
                          width: `${(part.share * 100).toFixed(2)}%`,
                          background: part.color,
                        }}
                      />
                    ) : null,
                  )}
                </span>
              ),
            };
          })}
        />
      </BoardCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <SourceBreakdown tokens={tokens} compare={ctx.compare} />
        <BotBreakdown tokens={tokens} compare={ctx.compare} ctx={ctx} />
      </div>

      <SessionsBoard tokens={tokens} />

      <BoardNotes notes={tokens.notes} />
    </div>
  );
}

function SpeedSection({ tokens, compare }: { tokens: InsightsTokensResponse; compare: boolean }) {
  const { speed } = tokens;
  const calls = speed.calls;
  const labels = speed.series.map((entry) => shortDay(entry.day));
  const sample = (entry: { p50: number | null; n: number }) => (entry.n >= 3 ? entry.p50 : null);
  const current = speed.series.map(sample);
  const p90 = speed.series.map((entry) => (entry.n >= 3 ? entry.p90 : null));
  const previous =
    compare && speed.previousSeries.length === speed.series.length
      ? speed.previousSeries.map(sample)
      : null;
  const series = [
    { key: "p50", label: "中位", color: "var(--board-series-1)", values: current },
    {
      key: "p90",
      label: "P90",
      color: "var(--board-series-2)",
      values: p90,
      dashed: true,
    },
    ...(previous
      ? [
          {
            key: "prev",
            label: "上期中位",
            color: "var(--board-axis-text)",
            values: previous,
            dashed: true,
          },
        ]
      : []),
  ];
  return (
    <BoardCard
      title="Tok/S（端到端吞吐）"
      subtitle="调用级口径：本次模型调用输出 token ÷ 本次调用总耗时（含首字等待）；生成阶段速度只在悬浮明细作参考"
    >
      {!calls.hasData ? (
        <EmptyState
          title="自埋点上线后开始统计"
          hint="历史模型调用没有输出 token 与耗时的配对记录，不做估算回填；轮次级 Tok/S 仍可在「任务与效率」查看。"
        />
      ) : (
        <div className="space-y-3">
          <MiniStats
            items={[
              {
                key: "p50",
                label: "端到端 Tok/S 中位",
                value: formatSampleSpeed(calls.n, calls.p50),
                sub: `${formatInteger(calls.n)} 次有效调用`,
              },
              {
                key: "p90",
                label: "端到端 Tok/S P90",
                value: formatSampleSpeed(calls.n, calls.p90),
              },
              {
                key: "n",
                label: "有效调用数",
                value: formatInteger(calls.n),
                sub: "completed · 输出>0 · 耗时≥100ms",
              },
              {
                key: "ttfb",
                label: "首字等待中位",
                value: calls.ttfbP50 === null ? "—" : formatDuration(calls.ttfbP50),
              },
            ]}
          />
          <LineChart
            labels={labels}
            series={series}
            ariaLabel="每日端到端 Tok/S 趋势"
            formatValue={(value) => `${formatSpeedNumber(value)} Tok/S`}
            formatAxis={(value) => formatSpeedNumber(value)}
            emptyText="自埋点上线后开始统计"
            tooltip={(index) => {
              const day = speed.series[index];
              if (!day) return labels[index] ?? "";
              return (
                <>
                  <TooltipTitle>{day.day}</TooltipTitle>
                  <TooltipRow
                    label="中位 Tok/S"
                    swatch="var(--board-series-1)"
                    value={day.n >= 3 ? formatSampleSpeed(day.n, day.p50) : "样本不足"}
                  />
                  <TooltipRow
                    label="P90 Tok/S"
                    swatch="var(--board-series-2)"
                    value={day.n >= 3 ? formatSampleSpeed(day.n, day.p90) : "样本不足"}
                  />
                  <TooltipRow label="有效调用" value={`${formatInteger(day.n)} 次`} />
                </>
              );
            }}
          />
          <div>
            <h3 className="mb-1.5 text-xs font-medium">按模型对比</h3>
            {speed.byModel.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">所选区间没有可用的调用级速度样本</p>
            ) : (
              <>
                <div className="hidden grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,0.8fr))] gap-2 px-1 pb-1 text-[10px] text-faint-foreground sm:grid">
                  <span>模型</span>
                  <span>端到端 Tok/S 中位</span>
                  <span>P90</span>
                  <span>有效调用</span>
                  <span>输出 Token</span>
                </div>
                <ul className="divide-y divide-border/60">
                  {speed.byModel.map((row) => (
                    <li
                      key={row.model}
                      className="grid grid-cols-2 gap-x-3 gap-y-1 px-1 py-2 text-xs sm:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,0.8fr))] sm:items-center"
                    >
                      <span className="col-span-2 min-w-0 truncate font-medium sm:col-span-1">
                        {row.model}
                      </span>
                      <MetricCell
                        label="Tok/S 中位"
                        value={formatSampleSpeed(row.calls, row.p50)}
                      />
                      <MetricCell label="P90" value={formatSampleSpeed(row.calls, row.p90)} />
                      <MetricCell label="有效调用" value={formatInteger(row.calls)} />
                      <MetricCell label="输出 Token" value={formatTokens(row.outputTokens)} />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      )}
    </BoardCard>
  );
}

function TokenTrendCard({ tokens, compare }: { tokens: InsightsTokensResponse; compare: boolean }) {
  const [dim, setDim] = useState<Dim>("model");
  const [metric, setMetric] = useState<TokenMetric>("total");
  const [chartKind, setChartKind] = useState<ChartKind>("bars");
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const rows = useMemo(() => {
    if (dim === "model") {
      return tokens.byModel.map((row, index) => ({
        key: row.key,
        label: row.label,
        color: seriesColor(index),
        share: row.share,
        total: row.slice.total,
      }));
    }
    if (dim === "source") {
      return tokens.bySource.map((row) => ({
        key: row.key,
        label: sourceBucketLabel(row.key),
        color: SOURCE_COLORS[row.key as InsightsSourceBucket] ?? "var(--board-series-3)",
        share: row.share,
        total: row.slice.total,
      }));
    }
    return tokens.byBot.map((row, index) => ({
      key: row.key,
      label: row.label,
      color: seriesColor(index),
      share: row.share,
      total: row.slice.total,
    }));
  }, [dim, tokens.byModel, tokens.bySource, tokens.byBot]);

  const visible = rows.filter((row) => !hidden.has(row.key));
  const chartColor = (row: (typeof rows)[number]) => row.color;

  const metricLabel = METRIC_OPTIONS.find((option) => option.key === metric)?.label ?? "总量";
  const dimLabel = DIM_OPTIONS.find((option) => option.key === dim)?.label ?? "模型";
  const buckets = tokens.series.map((point) => ({ key: point.day, label: shortDay(point.day) }));
  const values: Record<string, Record<string, number>> = {};
  for (const point of tokens.series) {
    const bucketValues: Record<string, number> = {};
    for (const row of visible) {
      bucketValues[row.key] = peekDay(point, dim, row.key, metric);
    }
    values[point.day] = bucketValues;
  }
  const previousTotals =
    compare && tokens.previousSeries.length === tokens.series.length
      ? tokens.previousSeries.map((point) =>
          rows.reduce((sum, row) => sum + peekDay(point, dim, row.key, metric), 0),
        )
      : null;
  const chartSeries: StackedSeries[] = visible.map((row) => ({
    key: row.key,
    label: row.label,
    color: chartColor(row),
  }));
  const lineSeries = visible.map((row) => ({
    key: `line-${row.key}`,
    label: row.label,
    color: chartColor(row),
    values: tokens.series.map((point) => peekDay(point, dim, row.key, metric)),
  }));
  const formatValue = (value: number) =>
    metric === "total" ? formatTokens(value) : `${formatTokens(value)}`;

  function toggleRow(key: string) {
    setHidden((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function changeDim(next: Dim) {
    setDim(next);
    setHidden(new Set());
  }

  return (
    <BoardCard
      title="Token 趋势"
      subtitle={`按${dimLabel}拆分 · 指标：${metricLabel}${
        compare && previousTotals ? " · 虚线为上一周期同日合计" : ""
      }`}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Segmented
            label="拆分维度"
            options={DIM_OPTIONS}
            value={dim}
            onChange={changeDim}
            variant="text"
          />
          <Segmented
            label="统计指标"
            options={METRIC_OPTIONS}
            value={metric}
            onChange={setMetric}
            variant="text"
          />
          <Segmented
            label="图形类型"
            options={CHART_OPTIONS}
            value={chartKind}
            onChange={setChartKind}
            variant="text"
          />
        </div>
        <LegendChips
          items={rows.map((row) => ({
            key: row.key,
            label: row.label,
            color: row.color,
            detail: `${formatTokens(row.total)} · ${formatPercent(row.share)}`,
          }))}
          hidden={hidden}
          onToggle={toggleRow}
        />
        {visible.length === 0 ? (
          <EmptyState title="所有分类都已隐藏" hint="点击上方图例重新显示分类" compact />
        ) : chartKind === "bars" ? (
          <StackedBars
            buckets={buckets}
            series={chartSeries}
            values={values}
            previousTotals={previousTotals}
            formatValue={formatValue}
            formatAxis={(value) => formatTokens(value)}
            ariaLabel={`Token 趋势堆叠柱状图（按${dimLabel}）`}
            emptyText="所选区间没有 Token 消耗"
            tooltip={(bucket) => {
              const point = tokens.series.find((entry) => entry.day === bucket.key);
              if (!point) return bucket.label;
              const total = visible.reduce(
                (sum, row) => sum + peekDay(point, dim, row.key, metric),
                0,
              );
              return (
                <>
                  <TooltipTitle>{point.day}</TooltipTitle>
                  {visible.slice(0, 6).map((row) => (
                    <TooltipRow
                      key={row.key}
                      label={row.label}
                      swatch={row.color}
                      value={formatTokens(peekDay(point, dim, row.key, metric))}
                    />
                  ))}
                  {visible.length > 6 ? (
                    <TooltipRow label="其余分类" value={`${visible.length - 6} 项`} />
                  ) : null}
                  <TooltipRow label="合计" value={formatValue(total)} />
                </>
              );
            }}
          />
        ) : (
          <LineChart
            labels={buckets.map((bucket) => bucket.label)}
            series={lineSeries}
            ariaLabel={`Token 趋势折线图（按${dimLabel}）`}
            formatValue={formatValue}
            formatAxis={(value) => formatTokens(value)}
            emptyText="所选区间没有 Token 消耗"
            tooltip={(index) => {
              const point = tokens.series[index];
              if (!point) return buckets[index]?.label ?? "";
              const total = visible.reduce(
                (sum, row) => sum + peekDay(point, dim, row.key, metric),
                0,
              );
              return (
                <>
                  <TooltipTitle>{point.day}</TooltipTitle>
                  {visible.slice(0, 6).map((row) => (
                    <TooltipRow
                      key={row.key}
                      label={row.label}
                      swatch={row.color}
                      value={formatTokens(peekDay(point, dim, row.key, metric))}
                    />
                  ))}
                  {visible.length > 6 ? (
                    <TooltipRow label="其余分类" value={`${visible.length - 6} 项`} />
                  ) : null}
                  <TooltipRow label="合计" value={formatValue(total)} />
                </>
              );
            }}
          />
        )}
      </div>
    </BoardCard>
  );
}

function changeText(change: number | null): string | null {
  if (change === null || !Number.isFinite(change)) return null;
  const pct = Math.round(change * 100);
  if (pct === 0) return "较上期持平";
  return `较上期 ${pct > 0 ? "↑" : "↓"} ${Math.abs(pct)}%`;
}

function SourceBreakdown({
  tokens,
  compare,
}: {
  tokens: InsightsTokensResponse;
  compare: boolean;
}) {
  const total = tokens.summary.total;
  return (
    <BoardCard title="来源拆分" subtitle="已归属 Bot 的 Token 去向">
      {tokens.bySource.length === 0 ? (
        <EmptyState title="所选区间没有已归属 Bot 的 Token 消耗" compact />
      ) : (
        <ul className="divide-y divide-border/60">
          {tokens.bySource.map((row) => {
            const change = compare ? changeText(row.change) : null;
            return (
              <li key={row.key} className="py-2.5 first:pt-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="size-2 shrink-0 rounded-sm"
                      style={{
                        background:
                          SOURCE_COLORS[row.key as InsightsSourceBucket] ?? "var(--board-series-3)",
                      }}
                      aria-hidden="true"
                    />
                    <span className="truncate font-medium">{sourceBucketLabel(row.key)}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">
                    <span className="font-medium">{formatTokens(row.slice.total)}</span>{" "}
                    <span className="text-[11px] text-muted-foreground">
                      {formatPercent(row.share)}
                    </span>
                  </span>
                </div>
                <span
                  className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--board-track)" }}
                  aria-hidden="true"
                >
                  <span
                    className="block h-full rounded-full"
                    style={{
                      width: `${Math.min(100, Math.max(0, row.share * 100)).toFixed(1)}%`,
                      background:
                        SOURCE_COLORS[row.key as InsightsSourceBucket] ?? "var(--board-series-3)",
                    }}
                  />
                </span>
                <div className="mt-1.5 flex flex-wrap justify-between gap-x-2 text-[11px] text-muted-foreground">
                  <span>
                    {row.runs !== undefined
                      ? `运行 ${formatInteger(row.runs)} 次 · 平均 ${
                          row.avgPerRun === null ? "—" : formatTokens(Math.round(row.avgPerRun))
                        } / 运行`
                      : "不属于单次运行的会话"}
                  </span>
                  {change ? (
                    <span className="tabular-nums" style={{ color: "var(--board-axis-text)" }}>
                      {change}
                    </span>
                  ) : null}
                </div>
                {row.key === "other" && tokens.otherBreakdown.length > 0 ? (
                  <ul className="mt-2 space-y-1 border-l border-border/60 pl-2.5 text-[11px]">
                    {tokens.otherBreakdown.map((part) => (
                      <li key={part.key} className="flex items-baseline justify-between gap-2">
                        <span className="text-muted-foreground">{part.label}</span>
                        <span className="shrink-0 tabular-nums">
                          {formatTokens(part.slice.total)}{" "}
                          <span className="text-muted-foreground">
                            {formatPercent(
                              row.slice.total > 0 ? part.slice.total / row.slice.total : 0,
                            )}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {tokens.unassigned.total > 0 ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px]">
          <span className="text-muted-foreground">未归属 Bot（单列，不计入合计）</span>
          <span className="tabular-nums">
            {formatTokens(tokens.unassigned.total)} Token · {formatInteger(tokens.unassigned.calls)}{" "}
            次调用
          </span>
        </div>
      ) : null}
      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        合计 + 未归属 Bot = 内核总量；「其他内核调用」属于已归属 Bot
        但不属于任何一次运行的会话（如语音助手后台、定时任务内部、子代理等）。
      </p>
      <p className="mt-1 text-[11px] text-muted-foreground">当前筛选合计：{formatTokens(total)}</p>
    </BoardCard>
  );
}

function BotBreakdown({
  tokens,
  compare,
  ctx,
}: {
  tokens: InsightsTokensResponse;
  compare: boolean;
  ctx: TabContext;
}) {
  return (
    <BoardCard title="Bot 消耗榜" subtitle="点击任一行进入 Bot 详情">
      <BarList
        emptyText="所选区间没有 Bot 消耗 Token"
        onRowClickLabel="查看 Bot"
        rows={tokens.byBot.map((row) => {
          const delta = compare ? formatDelta(row.slice.total, row.previousTotal) : null;
          const parts = [
            `运行 ${formatInteger(row.runs ?? 0)} 次`,
            row.avgPerRun === null
              ? "平均 —"
              : `平均 ${formatTokens(Math.round(row.avgPerRun))} / 运行`,
            delta ? delta.text : "",
          ].filter(Boolean);
          return {
            key: row.key,
            label: row.label,
            value: row.slice.total,
            valueLabel: formatTokens(row.slice.total),
            share: row.share,
            title: `${row.label}：${formatExact(row.slice.total)} Token`,
            sublabel: parts.join(" · "),
            onClick: row.botId ? () => ctx.openBot(row.botId!) : undefined,
          };
        })}
      />
    </BoardCard>
  );
}

function sessionHref(row: InsightsTokensResponse["topSessions"][number]): string | null {
  if (!row.botId) return null;
  if (row.runId) return `/app/${row.botId}?m=${encodeURIComponent(`engine:${row.runId}`)}`;
  return `/app/${row.botId}`;
}

function SessionsBoard({ tokens }: { tokens: InsightsTokensResponse }) {
  return (
    <BoardCard
      title="会话 Token 榜 Top 10"
      subtitle={`所选区间共 ${formatInteger(tokens.sessions)} 个活跃会话；点击进入对应会话`}
    >
      {tokens.topSessions.length === 0 ? (
        <EmptyState
          title="所选区间没有会话 Token 数据"
          hint="会话归属依赖内核会话与运行的对应关系。"
        />
      ) : (
        <ul className="divide-y divide-border/60">
          {tokens.topSessions.map((row) => {
            const href = sessionHref(row);
            const shares = compositionShares(
              row.slice.input,
              row.slice.cacheRead,
              row.slice.output,
            );
            const body = (
              <>
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium">
                      {row.title || "未命名会话"}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {row.botName} · {sourceBucketLabel(row.source)} ·{" "}
                      {formatDateTime(row.startedAt)} ~ {formatDateTime(row.endedAt)}
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-xs tabular-nums">
                    <span
                      className="block font-medium"
                      title={`${formatExact(row.slice.total)} Token`}
                    >
                      {formatTokens(row.slice.total)}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">
                      {formatInteger(row.slice.calls)} 次调用
                    </span>
                  </span>
                </span>
                <span
                  className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--board-track)" }}
                  aria-hidden="true"
                >
                  {(
                    [
                      ["input", shares.input],
                      ["cacheRead", shares.cacheRead],
                      ["output", shares.output],
                    ] as const
                  ).map(([key, share]) =>
                    share > 0 ? (
                      <span
                        key={key}
                        style={{
                          width: `${(share * 100).toFixed(2)}%`,
                          background: TOKEN_PART_COLORS[key],
                        }}
                      />
                    ) : null,
                  )}
                </span>
                <span className="mt-1.5 flex flex-wrap justify-between gap-x-3 text-[11px] text-muted-foreground">
                  <span>调用级 Tok/S 中位 {formatSampleSpeed(row.speedN, row.speedP50)}</span>
                  <span>轮次吞吐 {formatSampleSpeed(row.runSpeedN, row.runSpeedP50)}</span>
                </span>
              </>
            );
            return (
              <li key={`${row.botId ?? "unknown"}:${row.sessionId}`}>
                {href ? (
                  <Link
                    to={href}
                    className="board-focusable block rounded-lg px-2 py-2.5 transition-colors hover:bg-[var(--board-hover)]"
                  >
                    {body}
                  </Link>
                ) : (
                  <div className="block px-2 py-2.5">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </BoardCard>
  );
}
