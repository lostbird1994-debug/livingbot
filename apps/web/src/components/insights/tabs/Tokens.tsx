import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ChevronRight } from "lucide-react";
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
  formatCost,
  formatDayInput,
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
import { useStickyState } from "../../../lib/insights-sticky";
import type { TabContext } from "./shared";
import { insightsParams, MetricCell, MiniStats, TabState, trendParams, useInsightsData } from "./shared";

type Dim = "model" | "source" | "bot";
type TokenMetric = "total" | "input" | "output" | "cacheRead";
type ChartKind = "bars" | "lines";

const SOURCE_COLORS: Record<InsightsSourceBucket, string> = {
  chat: "var(--board-series-1)",
  routine: "var(--board-series-2)",
  delegation: "var(--board-series-4)",
  other: "var(--board-series-3)",
  unassigned: "var(--board-series-5)",
};

export function TokensTab({ ctx }: { ctx: TabContext }) {
  const query = useInsightsData<InsightsTokensResponse>(
    ["insights", "tokens", ctx.from, ctx.to, ctx.botId ?? "", ctx.source, ctx.trendFrom ?? 0],
    `/api/insights/tokens?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source, trendParams(ctx.trendFrom))}`,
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

function daySpanFocus(
  points: { day: string }[],
  firstDay: string,
  lastDay: string,
): { from: number; to: number } | null {
  const inside = points
    .map((point, index) => (point.day >= firstDay && point.day <= lastDay ? index : -1))
    .filter((index) => index >= 0);
  if (!inside.length || inside.length === points.length) return null;
  return { from: inside[0]!, to: inside[inside.length - 1]! };
}

function TokensContent({ tokens, ctx }: { tokens: InsightsTokensResponse; ctx: TabContext }) {
  const { t } = useLingui();
  const summary = tokens.summary;
  const previous = tokens.previous;
  const firstDay = formatDayInput(ctx.from);
  const lastDay = formatDayInput(ctx.to - 1);
  const selectedSeries = useMemo(
    () => tokens.series.filter((point) => point.day >= firstDay && point.day <= lastDay),
    [tokens.series, firstDay, lastDay],
  );
  const peak = useMemo(
    () =>
      selectedSeries.reduce<InsightsTokenDayPoint | null>(
        (best, point) => (best === null || point.total > best.total ? point : best),
        null,
      ),
    [selectedSeries],
  );
  const hitRate = cacheHitRate(summary.input, summary.cacheRead);
  const previousHitRate = cacheHitRate(previous.input, previous.cacheRead);
  const delta = (
    current: number | null | undefined,
    prev: number | null | undefined,
    options: { unit?: "value" | "ratio"; higherIsBetter?: boolean | null } = {},
  ) => (ctx.compare ? formatDelta(current, prev, options) : null);
  const outputSpeed = tokens.speed.output;
  const items: StatItem[] = [
    {
      key: "total",
      label: t`Total tokens`,
      value: formatTokens(summary.total),
      valueTitle: t`${formatExact(summary.total)} tokens`,
      sub: t`${formatInteger(summary.calls)} model calls`,
      delta: delta(summary.total, previous.total),
    },
    {
      key: "input",
      label: t`Input tokens`,
      value: formatTokens(summary.input),
      valueTitle: t`${formatExact(summary.input)} tokens`,
      sub: t`${formatPercent(summary.total > 0 ? summary.input / summary.total : null)} of total`,
      delta: delta(summary.input, previous.input),
    },
    {
      key: "cacheRead",
      label: t`Cache read tokens`,
      value: formatTokens(summary.cacheRead),
      valueTitle: t`${formatExact(summary.cacheRead)} tokens`,
      sub: t`Hit rate ${formatPercent(hitRate)}`,
      delta: delta(summary.cacheRead, previous.cacheRead),
    },
    {
      key: "output",
      label: t`Output tokens`,
      value: formatTokens(summary.output),
      valueTitle: t`${formatExact(summary.output)} tokens`,
      sub: t`${formatPercent(summary.total > 0 ? summary.output / summary.total : null)} of total`,
      delta: delta(summary.output, previous.output),
    },
    {
      key: "hitRate",
      label: t`Cache hit rate`,
      value: formatPercent(hitRate),
      sub: t`Cache read ÷ (input + cache read)`,
      delta: delta(hitRate, previousHitRate, { unit: "ratio", higherIsBetter: true }),
    },
    {
      key: "calls",
      label: t`Model calls`,
      value: formatInteger(summary.calls),
      sub: t`Calls from all attributed bots`,
      delta: delta(summary.calls, previous.calls),
    },
    {
      key: "sessions",
      label: t`Active sessions`,
      value: formatInteger(tokens.sessions),
      sub: t`Sessions with token spend`,
    },
    {
      key: "peakDay",
      label: t`Peak day`,
      value: peak && peak.total > 0 ? formatTokens(peak.total) : "—",
      valueTitle:
        peak && peak.total > 0 ? t`${peak.day}: ${formatExact(peak.total)} tokens` : undefined,
      sub: peak && peak.total > 0 ? shortDay(peak.day) : t`No spend in this range`,
    },
    {
      key: "speed",
      label: t`Output speed`,
      value: formatSampleSpeed(outputSpeed.n, outputSpeed.speed),
      valueTitle: t`Output speed = total output tokens ÷ total streaming time (call duration minus time to first token)`,
      sub:
        outputSpeed.n > 0
          ? t`${formatInteger(outputSpeed.n)} valid calls`
          : t`Collected since instrumentation shipped`,
    },
  ];
  return (
    <div className="space-y-4">
      <StatStrip items={items} deltaTitle={ctx.compareLabel} />

      <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="board-card flex min-w-0 flex-col justify-between gap-4 p-4 md:p-5">
          <div className="text-sm font-medium">{t`Cost`}</div>
          <div>
            <div
              className="font-semibold leading-none tracking-tight"
              style={{ fontSize: "clamp(24px, 2.6vw, 34px)" }}
            >
              {formatCost(summary)}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              {summary.priced
                ? t`Estimated from model unit prices, counting model calls in the selected range only.`
                : t`No unit prices configured for the models, so this period only counts tokens; the amount will appear here once prices are set.`}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {t`${formatInteger(summary.calls)} model calls in total`}
            </p>
          </div>
        </aside>
        <SpeedSection tokens={tokens} compare={ctx.compare} firstDay={firstDay} lastDay={lastDay} />
      </div>

      <TokenTrendCard
        tokens={tokens}
        compare={ctx.compare}
        firstDay={firstDay}
        lastDay={lastDay}
      />

      <BoardCard
        title={t`Model ranking`}
        subtitle={t`Sorted by tokens descending; models without unit prices show tokens only`}
        action={
          <span className="text-[11px] text-muted-foreground">
            {t`Total ${formatTokens(summary.total)}`}
          </span>
        }
      >
        <BarList
          emptyText={t`No model usage in this range`}
          rows={tokens.byModel.map((row, index) => {
            const speedRow = tokens.speed.byModel.find((entry) => entry.model === row.key);
            const shares = compositionShares(
              row.slice.input,
              row.slice.cacheRead,
              row.slice.output,
            );
            const parts: { key: string; label: string; share: number; color: string }[] = [
              { key: "input", label: t`Input`, share: shares.input, color: TOKEN_PART_COLORS.input },
              {
                key: "cacheRead",
                label: t`Cache read`,
                share: shares.cacheRead,
                color: TOKEN_PART_COLORS.cacheRead,
              },
              {
                key: "output",
                label: t`Output`,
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
              title: t`${row.label}: ${formatExact(row.slice.total)} tokens`,
              sublabel: t`${formatInteger(row.slice.calls)} calls · End-to-end Tok/S median ${
                speedRow ? formatSampleSpeed(speedRow.calls, speedRow.p50) : "—"
              } · Input ${formatTokens(row.slice.input)} / Cache read ${formatTokens(
                row.slice.cacheRead,
              )} / Output ${formatTokens(row.slice.output)}`,
              trailing: (
                <Badge title={t`No unit price configured for this model; tokens only this period`}>
                  {t`Unpriced`}
                </Badge>
              ),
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

function SpeedSection({
  tokens,
  compare,
  firstDay,
  lastDay,
}: {
  tokens: InsightsTokensResponse;
  compare: boolean;
  firstDay: string;
  lastDay: string;
}) {
  const { t } = useLingui();
  const { speed } = tokens;
  const focusRange = daySpanFocus(speed.series, firstDay, lastDay);
  const calls = speed.calls;
  const output = speed.output;
  const labels = speed.series.map((entry) => shortDay(entry.day));
  const sample = (entry: { p50: number | null; n: number }) => (entry.n >= 3 ? entry.p50 : null);
  const current = speed.series.map(sample);
  const p90 = speed.series.map((entry) => (entry.n >= 3 ? entry.p90 : null));
  const previous =
    compare && speed.previousSeries.length === speed.series.length
      ? speed.previousSeries.map(sample)
      : null;
  const series = [
    { key: "p50", label: t`Median`, color: "var(--board-series-1)", values: current },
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
            label: t`Previous median`,
            color: "var(--board-axis-text)",
            values: previous,
            dashed: true,
          },
        ]
      : []),
  ];
  return (
    <BoardCard
      title={t`Output speed & call throughput`}
      subtitle={t`Output speed = total output tokens ÷ streaming time (call duration minus time to first token), the same definition as the harness readout; end-to-end Tok/S includes the first-token wait`}
    >
      {!calls.hasData ? (
        <EmptyState
          title={t`Collected since instrumentation shipped`}
          hint={t`Historical model calls have no paired output-token and duration records, so nothing is back-filled; turn-level Tok/S is still available on the Tasks & efficiency tab.`}
        />
      ) : (
        <div className="space-y-3">
          <MiniStats
            items={[
              {
                key: "output",
                label: t`Output speed (no first-token wait)`,
                value: formatSampleSpeed(output.n, output.speed),
                sub: t`Pooled · ${formatInteger(output.n)} calls`,
              },
              {
                key: "p50",
                label: t`End-to-end Tok/S median`,
                value: formatSampleSpeed(calls.n, calls.p50),
                sub: t`${formatInteger(calls.n)} valid calls`,
              },
              {
                key: "p90",
                label: t`End-to-end Tok/S P90`,
                value: formatSampleSpeed(calls.n, calls.p90),
              },
              {
                key: "ttfb",
                label: t`Time to first token median`,
                value: calls.ttfbP50 === null ? "—" : formatDuration(calls.ttfbP50),
              },
            ]}
          />
          <LineChart
            labels={labels}
            series={series}
            focusRange={focusRange}
            ariaLabel={t`Daily end-to-end Tok/S trend`}
            formatValue={(value) => t`${formatSpeedNumber(value)} Tok/S`}
            formatAxis={(value) => formatSpeedNumber(value)}
            emptyText={t`Collected since instrumentation shipped`}
            tooltip={(index) => {
              const day = speed.series[index];
              if (!day) return labels[index] ?? "";
              return (
                <>
                  <TooltipTitle>{day.day}</TooltipTitle>
                  <TooltipRow
                    label={t`Median Tok/S`}
                    swatch="var(--board-series-1)"
                    value={day.n >= 3 ? formatSampleSpeed(day.n, day.p50) : t`Not enough samples`}
                  />
                  <TooltipRow
                    label={t`P90 Tok/S`}
                    swatch="var(--board-series-2)"
                    value={day.n >= 3 ? formatSampleSpeed(day.n, day.p90) : t`Not enough samples`}
                  />
                  <TooltipRow label={t`Valid calls`} value={t`${formatInteger(day.n)} calls`} />
                </>
              );
            }}
          />
          <div>
            <h3 className="mb-1.5 text-xs font-medium">{t`Compare by model`}</h3>
            {speed.byModel.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">
                {t`No usable call-level speed samples in this range`}
              </p>
            ) : (
              <>
                <div className="hidden grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,0.8fr))] gap-2 px-1 pb-1 text-[11px] text-muted-foreground sm:grid">
                  <span>{t`Model`}</span>
                  <span>{t`End-to-end Tok/S median`}</span>
                  <span>P90</span>
                  <span>{t`Valid calls`}</span>
                  <span>{t`Output tokens`}</span>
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
                        label={t`Tok/S median`}
                        value={formatSampleSpeed(row.calls, row.p50)}
                      />
                      <MetricCell label="P90" value={formatSampleSpeed(row.calls, row.p90)} />
                      <MetricCell label={t`Valid calls`} value={formatInteger(row.calls)} />
                      <MetricCell label={t`Output tokens`} value={formatTokens(row.outputTokens)} />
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

function TokenTrendCard({
  tokens,
  compare,
  firstDay,
  lastDay,
}: {
  tokens: InsightsTokensResponse;
  compare: boolean;
  firstDay: string;
  lastDay: string;
}) {
  const { t } = useLingui();
  const focusRange = daySpanFocus(tokens.series, firstDay, lastDay);
  const [dim, setDim] = useStickyState<Dim>("tokens.dim", "model");
  const [metric, setMetric] = useStickyState<TokenMetric>("tokens.metric", "total");
  const [chartKind, setChartKind] = useStickyState<ChartKind>("tokens.chartKind", "bars");
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const dimOptions: { key: Dim; label: string }[] = [
    { key: "model", label: t`Model` },
    { key: "source", label: t`Source` },
    { key: "bot", label: t`Bot` },
  ];
  const metricOptions: { key: TokenMetric; label: string }[] = [
    { key: "total", label: t`Total` },
    { key: "input", label: t`Input` },
    { key: "output", label: t`Output` },
    { key: "cacheRead", label: t`Cache read` },
  ];
  const chartOptions: { key: ChartKind; label: string }[] = [
    { key: "bars", label: t`Stacked bars` },
    { key: "lines", label: t`Lines` },
  ];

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

  const metricLabel = metricOptions.find((option) => option.key === metric)?.label ?? t`Total`;
  const dimLabel = dimOptions.find((option) => option.key === dim)?.label ?? t`Model`;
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
      title={t`Token trend`}
      subtitle={t`Split by ${dimLabel} · Metric: ${metricLabel}${
        compare && previousTotals ? " · dashed line is the same-day total last period" : ""
      }`}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Segmented
            label={t`Split by`}
            options={dimOptions}
            value={dim}
            onChange={changeDim}
            variant="text"
          />
          <Segmented
            label={t`Metric`}
            options={metricOptions}
            value={metric}
            onChange={setMetric}
            variant="text"
          />
          <Segmented
            label={t`Chart type`}
            options={chartOptions}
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
          <EmptyState
            title={t`All categories are hidden`}
            hint={t`Click the legend above to show categories again`}
            compact
          />
        ) : chartKind === "bars" ? (
          <StackedBars
            buckets={buckets}
            series={chartSeries}
            values={values}
            previousTotals={previousTotals}
            formatValue={formatValue}
            formatAxis={(value) => formatTokens(value)}
            dimmed={(key) => key < firstDay || key > lastDay}
            ariaLabel={t`Token trend, stacked bars (by ${dimLabel})`}
            emptyText={t`No token usage in this range`}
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
                    <TooltipRow
                      label={t`Other categories`}
                      value={t`${visible.length - 6} items`}
                    />
                  ) : null}
                  <TooltipRow label={t`Total`} value={formatValue(total)} />
                </>
              );
            }}
          />
        ) : (
          <LineChart
            labels={buckets.map((bucket) => bucket.label)}
            series={lineSeries}
            focusRange={focusRange}
            ariaLabel={t`Token trend, lines (by ${dimLabel})`}
            formatValue={formatValue}
            formatAxis={(value) => formatTokens(value)}
            emptyText={t`No token usage in this range`}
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
                    <TooltipRow
                      label={t`Other categories`}
                      value={t`${visible.length - 6} items`}
                    />
                  ) : null}
                  <TooltipRow label={t`Total`} value={formatValue(total)} />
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
  if (pct === 0) return t`Flat vs previous`;
  return t`vs previous ${pct > 0 ? "↑" : "↓"} ${Math.abs(pct)}%`;
}

function SourceBreakdown({
  tokens,
  compare,
}: {
  tokens: InsightsTokensResponse;
  compare: boolean;
}) {
  const { t } = useLingui();
  const total = tokens.summary.total;
  return (
    <BoardCard title={t`Breakdown by source`} subtitle={t`Where attributed bots' tokens went`}>
      {tokens.bySource.length === 0 ? (
        <EmptyState title={t`No token spend from attributed bots in this range`} compact />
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
                      ? t`${formatInteger(row.runs)} runs · Avg ${
                          row.avgPerRun === null ? "—" : formatTokens(Math.round(row.avgPerRun))
                        } / run`
                      : t`Sessions not tied to a single run`}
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
          <span className="text-muted-foreground">{t`Unattributed bots (listed separately, not in the total)`}</span>
          <span className="tabular-nums">
            {t`${formatTokens(tokens.unassigned.total)} tokens · ${formatInteger(tokens.unassigned.calls)} calls`}
          </span>
        </div>
      ) : null}
      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        {t`Total + unattributed bots = kernel total; “Other kernel calls” belong to attributed bots but not to any single run's session (e.g. voice assistant background, internal scheduled-task work, sub-agents).`}
      </p>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {t`Total for current filters: ${formatTokens(total)}`}
      </p>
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
  const { t } = useLingui();
  return (
    <BoardCard title={t`Bot token ranking`}>
      <BarList
        emptyText={t`No bot token spend in this range`}
        onRowClickLabel={t`View bot`}
        rows={tokens.byBot.map((row) => {
          const delta = compare ? formatDelta(row.slice.total, row.previousTotal) : null;
          const parts = [
            t`${formatInteger(row.runs ?? 0)} runs`,
            row.avgPerRun === null
              ? t`Avg —`
              : t`Avg ${formatTokens(Math.round(row.avgPerRun))} / run`,
            delta ? delta.text : "",
          ].filter(Boolean);
          return {
            key: row.key,
            label: row.label,
            value: row.slice.total,
            valueLabel: formatTokens(row.slice.total),
            share: row.share,
            title: t`${row.label}: ${formatExact(row.slice.total)} tokens`,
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
  const { t } = useLingui();
  return (
    <BoardCard
      title={t`Top 10 sessions by tokens`}
      subtitle={t`${formatInteger(tokens.sessions)} active sessions in this range`}
    >
      {tokens.topSessions.length === 0 ? (
        <EmptyState
          title={t`No session token data in this range`}
          hint={t`Session attribution depends on the kernel's mapping between sessions and runs.`}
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
                      {row.title || t`Untitled session`}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {row.botName} · {sourceBucketLabel(row.source)} ·{" "}
                      {formatDateTime(row.startedAt)} ~ {formatDateTime(row.endedAt)}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums">
                    <span className="text-right">
                      <span
                        className="block font-medium"
                        title={t`${formatExact(row.slice.total)} tokens`}
                      >
                        {formatTokens(row.slice.total)}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        {t`${formatInteger(row.slice.calls)} calls`}
                      </span>
                    </span>
                    {href ? (
                      <ChevronRight
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    ) : null}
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
                  <span>
                    {t`Call-level Tok/S median ${formatSampleSpeed(row.speedN, row.speedP50)}`}
                  </span>
                  <span>
                    {t`Turn throughput ${formatSampleSpeed(row.runSpeedN, row.runSpeedP50)}`}
                  </span>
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
