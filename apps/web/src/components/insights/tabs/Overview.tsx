import { useLingui } from "@lingui/react/macro";
import { BotAvatar } from "@livingbot/ui-web";
import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import type {
  InsightsActivityResponse,
  InsightsBreakdownRow,
  InsightsSummary,
} from "../../../../../../packages/workbench/src/contracts";
import {
  formatCost,
  formatDayInput,
  formatDelta,
  formatDuration,
  formatExact,
  formatInteger,
  formatPercent,
  formatSampleDuration,
  formatSampleSpeed,
  formatSignedPercent,
  formatSpeedNumber,
  formatTokens,
  MIN_SAMPLES,
  shortDay,
  sourceLabel,
  weekdayOf,
} from "../../../lib/insights-format";
import { periodHighlights } from "../../../lib/insights-highlights";
import { useStickyState } from "../../../lib/insights-sticky";
import {
  BarList,
  type BigStatItem,
  BigStats,
  BoardCard,
  BoardNotes,
  DonutChart,
  EmptyAction,
  EmptyState,
  HeatLegend,
  HeatMap,
  outcomeMeta,
  Segmented,
  StackedBars,
  type StackedSeries,
  type StatItem,
  StatStrip,
  seriesColor,
  sourceMeta,
  TooltipRow,
  TooltipTitle,
} from "../board";
import {
  focusDay,
  insightsParams,
  pointInRange,
  summaryQueryKey,
  type TabContext,
  TabState,
  trendParams,
  useInsightsData,
} from "./shared";

type HeatMetric = "tokens" | "runs" | "tools";

export function OverviewTab({ ctx }: { ctx: TabContext }) {
  const { t } = useLingui();
  const heatOptions: { key: HeatMetric; label: string }[] = [
    { key: "tokens", label: "Token" },
    { key: "runs", label: t`Runs` },
    { key: "tools", label: t`Tool calls` },
  ];
  const summaryQuery = useInsightsData<InsightsSummary>(
    summaryQueryKey(ctx.from, ctx.to, ctx.botId, ctx.source, ctx.day, ctx.trendFrom),
    `/api/insights/summary?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source, {
      day: ctx.day,
      ...trendParams(ctx.trendFrom),
    })}`,
  );
  const activityParams = new URLSearchParams({ days: "365" });
  if (ctx.botId) activityParams.set("botId", ctx.botId);
  if (ctx.source !== "all") activityParams.set("source", ctx.source);
  const activityQuery = useInsightsData<InsightsActivityResponse>(
    ["insights", "activity", ctx.botId ?? "", ctx.source],
    `/api/insights/activity?${activityParams.toString()}`,
  );
  const [heatMetric, setHeatMetric] = useStickyState<HeatMetric>("overview.heatMetric", "tokens");
  const [trendMode, setTrendMode] = useStickyState<"outcome" | "source">(
    "overview.trendMode",
    "outcome",
  );
  // A heat cell outside the selected range must not silently rewrite the range;
  // we say so and offer an explicit jump instead.
  const [outsideDay, setOutsideDay] = useState<string | null>(null);
  function selectHeatDay(day: string) {
    const result = focusDay(ctx, day);
    setOutsideDay(result === "outside" ? day : null);
  }

  const summary = summaryQuery.data;
  const activity = activityQuery.data;
  const sourceBreakdown = (summary?.bySource ?? [])
    .map((row) => t`${sourceLabel(row.source)} ${formatInteger(row.metrics.runs)} runs`)
    .join(", ");
  const activityByDay = useMemo(
    () => new Map((activity?.days ?? []).map((day) => [day.day, day])),
    [activity],
  );
  const heatDays = activity?.days ?? [];
  const heatMeta = useMemo(
    () =>
      heatMetric === "tokens"
        ? { label: "Token", format: formatTokens }
        : heatMetric === "runs"
          ? { label: t`Runs`, format: formatInteger }
          : { label: t`Tool calls`, format: formatInteger },
    [heatMetric, t],
  );
  const heatYear = useMemo(() => {
    const days = [...heatDays].sort((a, b) => a.day.localeCompare(b.day));
    let active = 0;
    let streak = 0;
    let longest = 0;
    let total = 0;
    let peak: { day: string; value: number } | null = null;
    for (const day of days) {
      const value =
        heatMetric === "tokens" ? day.tokens : heatMetric === "runs" ? day.runs : day.toolCalls;
      total += value;
      if (value > 0) {
        active += 1;
        streak += 1;
        if (streak > longest) longest = streak;
        if (!peak || value > peak.value) peak = { day: day.day, value };
      } else {
        streak = 0;
      }
    }
    return { totalDays: days.length, active, longest, total, peak };
  }, [heatDays, heatMetric]);

  return (
    <TabState query={summaryQuery}>
      {summary ? (
        <div className="space-y-2">
          <OverviewStats summary={summary} compare={ctx.compare} compareLabel={ctx.compareLabel} />

          <BoardCard
            title={t`Activity heatmap`}
            subtitle={t`Daily activity over the past year, independent of the time range above; click a day to focus it, click again to clear`}
            action={
              <Segmented
                label={t`Heatmap metric`}
                options={heatOptions}
                value={heatMetric}
                onChange={setHeatMetric}
                variant="text"
              />
            }
          >
            <div className="@container flex flex-wrap items-center gap-x-10 gap-y-5">
              <div className="min-w-0 flex-[1_1_852px]">
                <HeatMap
                  days={heatDays.map((day) => ({
                    day: day.day,
                    value:
                      heatMetric === "tokens"
                        ? day.tokens
                        : heatMetric === "runs"
                          ? day.runs
                          : day.toolCalls,
                  }))}
                  metricLabel={heatMeta.label}
                  valueFormat={heatMeta.format}
                  selectedDay={ctx.day}
                  onSelectDay={selectHeatDay}
                  renderTooltip={(day) => {
                    const entry = activityByDay.get(day);
                    if (!entry) {
                      return (
                        <>
                          <TooltipTitle>
                            {day} {weekdayOf(day)}
                          </TooltipTitle>
                          <TooltipRow label={t`No records that day`} value="—" />
                        </>
                      );
                    }
                    return (
                      <>
                        <TooltipTitle>
                          {day} {weekdayOf(day)}
                        </TooltipTitle>
                        <TooltipRow label={t`Runs`} value={t`${formatInteger(entry.runs)} runs`} />
                        <TooltipRow
                          label={t`Failed`}
                          value={
                            entry.runs > 0
                              ? t`${formatInteger(entry.failed)} runs (${formatPercent(entry.failed / entry.runs)})`
                              : "—"
                          }
                        />
                        <TooltipRow label="Token" value={formatTokens(entry.tokens)} />
                        <TooltipRow
                          label={t`Tool calls`}
                          value={t`${formatInteger(entry.toolCalls)} (${formatInteger(entry.toolsFailed)} failed)`}
                        />
                      </>
                    );
                  }}
                />
              </div>
              {heatDays.length > 0 ? (
                <aside
                  aria-label={t`Past year at a glance`}
                  className="flex min-w-[236px] flex-[0_1_352px] flex-col gap-3.5 @max-[1243px]:w-full @max-[1243px]:min-w-0 @max-[1243px]:flex-none"
                >
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-3 @max-[1243px]:grid-cols-4">
                    <div className="min-w-0">
                      <dt className="truncate text-[11px] leading-4 text-muted-foreground">
                        {t`Active days`}
                      </dt>
                      <dd className="mt-0.5 flex items-baseline gap-1.5">
                        <span className="text-[15px] leading-5 font-semibold tracking-tight tabular-nums">
                          {t`${formatInteger(heatYear.active)} days`}
                        </span>
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {t`${formatPercent(heatYear.totalDays > 0 ? heatYear.active / heatYear.totalDays : 0)} of days`}
                        </span>
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="truncate text-[11px] leading-4 text-muted-foreground">
                        {t`Longest streak`}
                      </dt>
                      <dd className="mt-0.5 text-[15px] leading-5 font-semibold tracking-tight tabular-nums">
                        {t`${formatInteger(heatYear.longest)} days`}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="truncate text-[11px] leading-4 text-muted-foreground">
                        {t`Peak day`}
                      </dt>
                      <dd className="mt-0.5 flex items-baseline gap-1.5">
                        <span className="text-[15px] leading-5 font-semibold tracking-tight tabular-nums">
                          {heatYear.peak ? heatMeta.format(heatYear.peak.value) : "—"}
                        </span>
                        {heatYear.peak ? (
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {shortDay(heatYear.peak.day)}
                          </span>
                        ) : null}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="truncate text-[11px] leading-4 text-muted-foreground">
                        {t`Full year total`}
                      </dt>
                      <dd className="mt-0.5 text-[15px] leading-5 font-semibold tracking-tight tabular-nums">
                        {heatMeta.format(heatYear.total)}
                      </dd>
                    </div>
                  </dl>
                  <div className="border-t pt-2.5" style={{ borderColor: "var(--board-divider)" }}>
                    <HeatLegend />
                  </div>
                </aside>
              ) : null}
            </div>
            {outsideDay ? (
              <div
                role="status"
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-2.5 py-2 text-[11px]"
              >
                <span>
                  {t`${outsideDay} is outside the current range (${formatDayInput(ctx.from)} to ${formatDayInput(ctx.to - 1)}).`}
                </span>
                <span className="flex items-center gap-1.5">
                  <EmptyAction
                    onClick={() => {
                      ctx.updateParams({
                        range: "custom",
                        cfrom: outsideDay,
                        cto: outsideDay,
                        day: outsideDay,
                      });
                      setOutsideDay(null);
                    }}
                  >
                    {t`View this day only`}
                  </EmptyAction>
                  <button
                    type="button"
                    onClick={() => setOutsideDay(null)}
                    className="board-focusable rounded-lg px-2 py-1 text-muted-foreground hover:text-foreground"
                  >
                    {t`Dismiss`}
                  </button>
                </span>
              </div>
            ) : null}
          </BoardCard>

          <DailyTrendCard
            summary={summary}
            compare={ctx.compare}
            mode={trendMode}
            onModeChange={setTrendMode}
            selectedDay={ctx.day}
            onSelectDay={selectHeatDay}
            from={ctx.from}
            to={ctx.to}
          />

          <div className="board-columns grid gap-5 lg:grid-cols-3 lg:gap-0">
            <BoardCard
              className="board-col"
              title={t`By source`}
              subtitle={ctx.day ? t`${ctx.day} only` : t`Filters every tab by source`}
            >
              <div className="flex flex-col items-center gap-3">
                <DonutChart
                  slices={summary.bySource.map((row) => ({
                    key: row.source,
                    label: sourceLabel(row.source),
                    value: row.metrics.runs,
                    color:
                      sourceMeta().find((meta) => meta.key === row.source)?.color ??
                      "var(--board-series-1)",
                  }))}
                  ariaLabel={t`Run source breakdown: ${sourceBreakdown}`}
                  centerValue={formatInteger(summary.metrics.runs)}
                  centerLabel={t`runs`}
                  formatValue={(value) => t`${formatInteger(value)} runs`}
                  selectedKey={ctx.source === "all" ? null : ctx.source}
                  onSelect={(key) =>
                    ctx.updateParams({
                      source: ctx.source === key ? null : key,
                      day: null,
                    })
                  }
                  emptyText={t`No runs in this range`}
                />
                <ul className="w-full space-y-0.5">
                  {summary.bySource.map((row) => {
                    const total = summary.metrics.runs;
                    const share = total > 0 ? row.metrics.runs / total : 0;
                    const active = ctx.source === row.source;
                    return (
                      <li key={row.source}>
                        <button
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            ctx.updateParams({
                              source: active ? null : row.source,
                              day: null,
                            })
                          }
                          className={`board-focusable block w-full rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)] ${
                            active ? "bg-[var(--board-active-bg)]" : ""
                          }`}
                        >
                          <span className="flex items-baseline justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className="size-2 shrink-0 rounded-[2px]"
                                style={{
                                  background:
                                    sourceMeta().find((meta) => meta.key === row.source)?.color ??
                                    "var(--board-series-1)",
                                }}
                                aria-hidden="true"
                              />
                              <span className="truncate font-medium">
                                {sourceLabel(row.source)}
                              </span>
                            </span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">
                              <span className="text-foreground">
                                {t`${formatInteger(row.metrics.runs)} runs`}
                              </span>{" "}
                              · {formatPercent(share)}
                            </span>
                          </span>
                          <span className="mt-0.5 flex justify-between text-[11px] text-muted-foreground">
                            <span>{t`${formatPercent(row.metrics.successRate)} success rate`}</span>
                            <span>
                              P50{" "}
                              {formatSampleDuration(
                                row.metrics.durationSamples,
                                row.metrics.durationP50Ms,
                              )}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </BoardCard>

            <BoardCard
              className="board-col"
              title={t`Model usage`}
              subtitle={ctx.day ? t`${ctx.day} only` : t`Sorted by tokens`}
            >
              <BarList
                rows={summary.byModel.map((row, index) => ({
                  key: row.key,
                  label: row.label,
                  value: row.slice.total,
                  valueLabel: formatTokens(row.slice.total),
                  share: row.share,
                  color: seriesColor(index),
                  title: t`${row.label}: ${formatExact(row.slice.total)} tokens`,
                }))}
                emptyText={t`No model usage in this range`}
              />
            </BoardCard>

            <BoardCard
              className="board-col"
              title={t`Top 5 tools`}
              subtitle={ctx.day ? t`${ctx.day} only` : t`Sorted by calls`}
            >
              <BarList
                rows={summary.aux.tools.slice(0, 5).map((tool, index) => ({
                  key: tool.name,
                  label: tool.name,
                  value: tool.calls,
                  valueLabel: t`${formatInteger(tool.calls)} calls`,
                  share:
                    summary.toolSummary.calls > 0 ? tool.calls / summary.toolSummary.calls : null,
                  color: seriesColor(index),
                }))}
                emptyText={t`No tool calls in this range`}
              />
            </BoardCard>
          </div>

          <BoardCard
            title={t`Bot performance`}
            subtitle={
              ctx.day
                ? t`${ctx.day} only; click a column header to sort`
                : t`Click a column header to sort`
            }
          >
            <BotBoard
              rows={summary.breakdown.filter((row) => row.kind === "bot")}
              bots={summary.options.bots}
              ctx={ctx}
            />
          </BoardCard>

          <details className="board-section">
            <summary className="cursor-pointer text-[13px] leading-5 font-semibold tracking-tight">
              {t`Daily data details`}
            </summary>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[560px] text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-[11px] text-muted-foreground">
                    <th className="py-1.5 pr-2 font-normal">{t`Date`}</th>
                    <th className="py-1.5 pr-2 font-normal">{t`Runs`}</th>
                    <th className="py-1.5 pr-2 font-normal">{t`Success rate`}</th>
                    <th className="py-1.5 pr-2 font-normal">P50</th>
                    <th className="py-1.5 pr-2 font-normal">Token</th>
                    <th className="py-1.5 font-normal">{t`Tool calls`}</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.series
                    .filter((point) => pointInRange(point, ctx.from, ctx.to))
                    .map((point) => {
                      const finished = point.completed + point.failed;
                      return (
                        <tr key={point.day} className="border-b border-border/60 last:border-0">
                          <td className="py-1.5 pr-2 tabular-nums">{point.day}</td>
                          <td className="py-1.5 pr-2 tabular-nums">{formatInteger(point.runs)}</td>
                          <td className="py-1.5 pr-2 tabular-nums">
                            {finished > 0 ? formatPercent(point.completed / finished) : "—"}
                          </td>
                          <td className="py-1.5 pr-2 tabular-nums">
                            {formatDuration(point.durationP50Ms)}
                          </td>
                          <td className="py-1.5 pr-2 tabular-nums">
                            {formatTokens(point.tokensTotal)}
                          </td>
                          <td className="py-1.5 tabular-nums">{formatInteger(point.toolCalls)}</td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </details>

          <PeriodHighlights summary={summary} ctx={ctx} />

          <BoardNotes notes={summary.aux.notes} />
        </div>
      ) : null}
    </TabState>
  );
}

function OverviewStats({
  summary,
  compare,
  compareLabel,
}: {
  summary: InsightsSummary;
  compare: boolean;
  compareLabel: string;
}) {
  const { t } = useLingui();
  const { metrics, previous, toolSummary, runSpeed, outputSpeed } = summary;
  const delta = (
    current: number | null | undefined,
    prev: number | null | undefined,
    options: { unit?: "value" | "ratio"; higherIsBetter?: boolean | null } = {},
  ) => (compare ? formatDelta(current, prev, options) : null);
  const sampleDelta = (
    samples: number,
    prevSamples: number,
    current: number | null,
    prev: number | null,
  ) => (samples >= 3 && prevSamples >= 3 ? delta(current, prev, { higherIsBetter: false }) : null);
  const speedReady = outputSpeed.n >= MIN_SAMPLES && outputSpeed.speed !== null;
  const speedTrend: NonNullable<BigStatItem["trend"]> = {
    points: summary.series.map((point) => ({
      label: shortDay(point.day),
      value: point.outputSpeedN >= MIN_SAMPLES ? point.outputSpeed : null,
    })),
    format: formatSpeedNumber,
    unit: "Tok/S",
    valueLabel: t`Output speed`,
    emptyLabel: t`No usable calls`,
  };
  const tokenTrend: NonNullable<BigStatItem["trend"]> = {
    points: summary.series.map((point) => ({
      label: shortDay(point.day),
      value: point.tokensTotal,
    })),
    format: formatTokens,
    unit: "Token",
    valueLabel: t`Token spend`,
  };
  const bigItems: BigStatItem[] = [
    {
      key: "speed",
      label: t`Speed · output speed`,
      hint: t`Output speed Tok/S = total output tokens ÷ total streaming time (each call's duration minus time to first token), the same definition as the harness readout; first-token wait and tool time are included in neither, longer generations weigh more`,
      value: speedReady ? formatSpeedNumber(outputSpeed.speed) : "—",
      unit: speedReady ? "Tok/S" : undefined,
      valueTitle: speedReady
        ? t`${formatTokens(outputSpeed.outputTokens)} output tokens over ${formatDuration(outputSpeed.decodeMs)} of streaming`
        : undefined,
      sub: (
        <>
          {speedReady
            ? t`Based on ${formatInteger(outputSpeed.n)} model calls`
            : outputSpeed.n > 0
              ? t`${formatInteger(outputSpeed.n)} valid calls; shows after ${MIN_SAMPLES}`
              : t`No calls with a first-token timestamp yet`}
          {" · "}
          {t`Turn throughput`} {formatSampleSpeed(runSpeed.n, runSpeed.p50)}
          {" · "}
          {t`First response P50`}{" "}
          {formatSampleDuration(metrics.firstResponseSamples, metrics.firstResponseP50Ms)}
        </>
      ),
      trend: speedTrend,
      trendColor: "var(--board-series-1)",
      trendLabel: t`Daily output speed`,
    },
    {
      key: "spend",
      label: t`Spend · total tokens`,
      hint: t`Total model tokens attributed to bots in the selected range (input + output + cache read/write)`,
      value: formatTokens(metrics.tokens.total),
      unit: "Token",
      valueTitle: `${formatExact(metrics.tokens.total)} Token`,
      sub: t`Estimated cost ${formatCost(metrics.tokens)} · ${formatInteger(metrics.tokens.calls)} model calls`,
      delta: delta(metrics.tokens.total, previous.tokens.total),
      trend: tokenTrend,
      trendColor: "var(--board-series-2)",
      trendLabel: t`Daily token spend`,
    },
  ];
  const items: StatItem[] = [
    {
      key: "success",
      label: t`Success rate`,
      value: formatPercent(metrics.successRate),
      sub: t`${formatInteger(metrics.completed + metrics.failed)} finished`,
      delta: delta(metrics.successRate, previous.successRate, {
        unit: "ratio",
        higherIsBetter: true,
      }),
    },
    {
      key: "runs",
      label: t`Runs`,
      value: formatInteger(metrics.runs),
      sub: t`${formatInteger(metrics.completed)} completed · ${formatInteger(metrics.failed)} failed`,
      delta: delta(metrics.runs, previous.runs),
    },
    {
      key: "p50",
      label: t`Typical duration P50`,
      value: formatSampleDuration(metrics.durationSamples, metrics.durationP50Ms),
      sub: t`${formatInteger(metrics.durationSamples)} samples`,
      delta: sampleDelta(
        metrics.durationSamples,
        previous.durationSamples,
        metrics.durationP50Ms,
        previous.durationP50Ms,
      ),
    },
    {
      key: "p90",
      label: t`Slow duration P90`,
      value: formatSampleDuration(metrics.durationSamples, metrics.durationP90Ms),
      sub: t`${formatInteger(metrics.durationSamples)} samples`,
      delta: sampleDelta(
        metrics.durationSamples,
        previous.durationSamples,
        metrics.durationP90Ms,
        previous.durationP90Ms,
      ),
    },
    {
      key: "tools",
      label: t`Tool calls`,
      value: formatInteger(toolSummary.calls),
      sub: t`${formatInteger(toolSummary.failed)} failed · ${formatInteger(toolSummary.toolCount)} tools`,
      delta: delta(toolSummary.calls, summary.previous.toolCalls),
    },
  ];
  return (
    <div>
      <BigStats items={bigItems} deltaTitle={compareLabel} />
      <StatStrip items={items} deltaTitle={compareLabel} />
    </div>
  );
}

function DailyTrendCard({
  summary,
  compare,
  mode,
  onModeChange,
  selectedDay,
  onSelectDay,
  from,
  to,
}: {
  summary: InsightsSummary;
  compare: boolean;
  mode: "outcome" | "source";
  onModeChange: (mode: "outcome" | "source") => void;
  selectedDay: string | null;
  onSelectDay: (day: string) => void;
  from: number;
  to: number;
}) {
  const { t } = useLingui();
  const trendModes: { key: "outcome" | "source"; label: string }[] = [
    { key: "outcome", label: t`By outcome` },
    { key: "source", label: t`By source` },
  ];
  const pointByDay = new Map(summary.series.map((point) => [point.day, point]));
  const padded = summary.series.some((point) => !pointInRange(point, from, to));
  const buckets = summary.series.map((point) => ({
    key: point.day,
    label: shortDay(point.day),
  }));
  const series: StackedSeries[] =
    mode === "outcome"
      ? outcomeMeta().map((meta) => ({ key: meta.key, label: meta.label, color: meta.color }))
      : sourceMeta().map((meta) => ({ key: meta.key, label: meta.label, color: meta.color }));
  const values: Record<string, Record<string, number>> = {};
  for (const point of summary.series) {
    values[point.day] =
      mode === "outcome"
        ? {
            completed: point.completed,
            failed: point.failed,
            cancelled: point.cancelled,
            interrupted: point.interrupted,
            active: point.active,
          }
        : {
            chat: point.sources.chat.runs,
            routine: point.sources.routine.runs,
            delegation: point.sources.delegation.runs,
          };
  }
  const previousTotals =
    compare && summary.previousSeries.length === summary.series.length
      ? summary.previousSeries.map((point) => point.runs)
      : null;
  return (
    <BoardCard
      title={t`Daily run trend`}
      subtitle={
        compare && previousTotals
          ? padded
            ? t`Dashed line is the previous period's same-day runs; faded bars are outside the selected range`
            : t`Dashed line is the previous period's same-day runs`
          : padded
            ? t`Faded bars are outside the selected range and only show the trend; click a bar inside the range to focus that day`
            : t`Stacked by day; click a bar to focus that day`
      }
      action={
        <Segmented
          label={t`Stack by`}
          options={trendModes}
          value={mode}
          onChange={onModeChange}
          variant="text"
        />
      }
    >
      <StackedBars
        buckets={buckets}
        series={series}
        values={values}
        previousTotals={previousTotals}
        formatValue={(value) => t`${formatInteger(value)} runs`}
        formatAxis={(value) => formatInteger(value)}
        selectedKey={selectedDay}
        onSelect={onSelectDay}
        dimmed={(key) => {
          const point = pointByDay.get(key);
          return point ? !pointInRange(point, from, to) : false;
        }}
        ariaLabel={t`Daily run trend stacked bar chart`}
        emptyText={t`No runs in this range`}
        tooltip={(bucket) => {
          const point = summary.series.find((entry) => entry.day === bucket.key);
          if (!point) return bucket.label;
          return (
            <>
              <TooltipTitle>{point.day}</TooltipTitle>
              {mode === "outcome" ? (
                <>
                  <TooltipRow label={t`Completed`} value={formatInteger(point.completed)} />
                  <TooltipRow label={t`Failed`} value={formatInteger(point.failed)} />
                  <TooltipRow label={t`Cancelled`} value={formatInteger(point.cancelled)} />
                  <TooltipRow label={t`Interrupted`} value={formatInteger(point.interrupted)} />
                </>
              ) : (
                <>
                  <TooltipRow label={t`Chat`} value={formatInteger(point.sources.chat.runs)} />
                  <TooltipRow
                    label={t`Scheduled tasks`}
                    value={formatInteger(point.sources.routine.runs)}
                  />
                  <TooltipRow
                    label={t`Delegation`}
                    value={formatInteger(point.sources.delegation.runs)}
                  />
                </>
              )}
              <TooltipRow label={t`Total`} value={t`${formatInteger(point.runs)} runs`} />
              <TooltipRow label="Token" value={formatTokens(point.tokensTotal)} />
            </>
          );
        }}
      />
    </BoardCard>
  );
}

function PeriodHighlights({ summary, ctx }: { summary: InsightsSummary; ctx: TabContext }) {
  const { t } = useLingui();
  const highlights = periodHighlights(summary, { compare: ctx.compare });
  if (!highlights.length) return null;
  return (
    <BoardCard title={t`Key takeaways`} subtitle={t`Where to look next`}>
      <ul className="grid gap-x-6 gap-y-3 sm:grid-cols-3">
        {highlights.map((entry) => (
          <li key={entry.key} className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{entry.label}</div>
            <div className="mt-1 truncate text-sm font-medium" title={entry.value}>
              {entry.value}
            </div>
            <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              {entry.detail}
            </div>
            {entry.action && entry.actionLabel ? (
              <button
                type="button"
                onClick={() => {
                  if (entry.action?.kind === "bot") ctx.openBot(entry.action.botId);
                  else if (entry.action?.kind === "tab") ctx.openTab(entry.action.tab);
                }}
                className="board-focusable mt-1.5 inline-flex items-center gap-0.5 rounded-sm text-xs font-medium text-[var(--board-series-1)] hover:underline"
              >
                {entry.actionLabel}
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </BoardCard>
  );
}

type BotSortKey = "runs" | "success" | "p50" | "speed" | "tokens" | "failed";

type BotAnomaly = "lowSuccess" | "slow" | "regressed";

function medianOf(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function botAnomalies(
  row: InsightsBreakdownRow,
  slowThreshold: number | null,
  compare: boolean,
): BotAnomaly[] {
  const metrics = row.metrics;
  const tags: BotAnomaly[] = [];
  if (metrics.runs >= 5 && metrics.successRate !== null && metrics.successRate < 0.9) {
    tags.push("lowSuccess");
  }
  if (
    slowThreshold !== null &&
    metrics.durationSamples >= 3 &&
    metrics.durationP90Ms !== null &&
    metrics.durationP90Ms > slowThreshold
  ) {
    tags.push("slow");
  }
  if (
    compare &&
    row.previous &&
    row.previous.runs >= 3 &&
    row.previous.durationP50Ms !== null &&
    row.previous.durationP50Ms > 0 &&
    metrics.durationSamples >= 3 &&
    metrics.durationP50Ms !== null &&
    metrics.durationP50Ms > row.previous.durationP50Ms * 1.3
  ) {
    tags.push("regressed");
  }
  return tags;
}

function BotBoard({
  rows,
  bots,
  ctx,
}: {
  rows: InsightsBreakdownRow[];
  bots: { id: string; name: string; color: string }[];
  ctx: TabContext;
}) {
  const { t } = useLingui();
  const [sortKey, setSortKey] = useStickyState<BotSortKey>("botBoard.sortKey", "runs");
  const [sortDir, setSortDir] = useStickyState<"desc" | "asc">("botBoard.sortDir", "desc");
  const [onlyAnomaly, setOnlyAnomaly] = useStickyState<boolean>("botBoard.onlyAnomaly", false);
  const [showAll, setShowAll] = useStickyState<boolean>("botBoard.showAll", false);
  const columns: { key: BotSortKey; label: string; help: string }[] = [
    {
      key: "runs",
      label: t`Runs`,
      help: t`Total runs started by this bot in the selected range (including failed, cancelled and interrupted)`,
    },
    {
      key: "success",
      label: t`Success rate`,
      help: t`Completed ÷ (completed + failed); cancelled and interrupted are excluded`,
    },
    {
      key: "p50",
      label: t`Typical duration`,
      help: t`P50 median duration: half of the runs are faster than this`,
    },
    {
      key: "speed",
      label: t`Turn throughput Tok/S`,
      help: t`Median turn throughput = output tokens ÷ run duration (completed runs only, including tool wait)`,
    },
    {
      key: "tokens",
      label: "Token",
      help: t`Total tokens this bot used this period`,
    },
    {
      key: "failed",
      label: t`Failed`,
      help: t`Runs marked as failed`,
    },
  ];
  const anomalyLabel = (tag: BotAnomaly) =>
    tag === "lowSuccess"
      ? t`Low success rate`
      : tag === "slow"
        ? t`Slow`
        : t`Slower than last period`;

  if (!rows.length) {
    return (
      <EmptyState
        title={t`No bot runs in this range`}
        compact
        action={
          <EmptyAction onClick={() => ctx.setRange("30d")}>{t`Switch to last 30 days`}</EmptyAction>
        }
      />
    );
  }

  const botColor = new Map(bots.map((bot) => [bot.id, bot.color]));
  const medianP50 = medianOf(
    rows
      .filter((row) => row.metrics.durationSamples >= 3 && row.metrics.durationP50Ms !== null)
      .map((row) => row.metrics.durationP50Ms as number),
  );
  const slowThreshold = medianP50 !== null ? medianP50 * 2 : null;
  const decorated = rows.map((row) => ({
    row,
    tags: botAnomalies(row, slowThreshold, ctx.compare),
  }));
  const anomalyCount = decorated.filter((entry) => entry.tags.length > 0).length;
  const filtered = decorated
    .filter((entry) => !onlyAnomaly || entry.tags.length > 0)
    .sort((a, b) => {
      const value = (entry: typeof a): number => {
        const metrics = entry.row.metrics;
        if (sortKey === "runs") return metrics.runs;
        if (sortKey === "success") return metrics.successRate ?? -1;
        if (sortKey === "p50")
          return metrics.durationSamples >= 3 ? (metrics.durationP50Ms ?? -1) : -1;
        if (sortKey === "speed")
          return entry.row.runSpeed.n >= 3 ? (entry.row.runSpeed.p50 ?? -1) : -1;
        if (sortKey === "tokens") return metrics.tokens.total;
        return metrics.failed;
      };
      const diff = value(a) - value(b);
      if (diff !== 0) return sortDir === "desc" ? -diff : diff;
      return a.row.name.localeCompare(b.row.name);
    });
  // Default to the top 5 so the page reads as a summary; "展开全部" shows the rest.
  const visible = showAll ? filtered : filtered.slice(0, 5);

  function toggleSort(key: BotSortKey) {
    if (key === sortKey) {
      setSortDir((current) => (current === "desc" ? "asc" : "desc"));
      return;
    }
    setSortKey(key);
    setSortDir("desc");
  }

  return (
    <div>
      {anomalyCount > 0 ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">
            {t`${formatInteger(anomalyCount)} bots need attention (see the criteria under "Column guide & anomaly rules" below)`}
          </span>
          <button
            type="button"
            aria-pressed={onlyAnomaly}
            onClick={() => setOnlyAnomaly((current) => !current)}
            className={`board-focusable rounded-full border border-border px-2 py-0.5 text-[11px] leading-4 transition-colors hover:bg-[var(--board-hover)] ${
              onlyAnomaly ? "bg-[var(--board-active-bg)] font-medium" : ""
            }`}
          >
            {t`Anomalies only (${formatInteger(anomalyCount)})`}
          </button>
        </div>
      ) : null}
      {visible.length === 0 ? (
        <EmptyState title={t`No bots match the anomaly filters`} compact />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-xs">
            <thead>
              <tr className="border-b border-border text-left text-[11px] text-muted-foreground">
                <th scope="col" className="py-1.5 pr-3 font-normal">
                  Bot
                </th>
                {columns.map((column) => {
                  const active = sortKey === column.key;
                  return (
                    <th
                      key={column.key}
                      scope="col"
                      aria-sort={
                        active ? (sortDir === "desc" ? "descending" : "ascending") : "none"
                      }
                      className="py-1.5 pr-3 text-right font-normal whitespace-nowrap"
                    >
                      <button
                        type="button"
                        title={column.help}
                        onClick={() => toggleSort(column.key)}
                        className="board-focusable inline-flex items-center gap-1 rounded-sm hover:text-foreground"
                      >
                        <span>{column.label}</span>
                        <span aria-hidden="true" className="text-[11px] leading-none">
                          {active ? (sortDir === "desc" ? "▼" : "▲") : "↕"}
                        </span>
                        <span
                          aria-hidden="true"
                          className="inline-grid size-4 place-items-center rounded-full border border-current text-[11px] leading-none"
                        >
                          ?
                        </span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visible.map(({ row, tags }) => {
                const metrics = row.metrics;
                const botId = row.botId || row.id;
                const success = metrics.successRate;
                const lowSuccess = tags.includes("lowSuccess");
                const runDelta = ctx.compare ? formatDelta(metrics.runs, row.previous?.runs) : null;
                return (
                  <tr
                    key={row.id}
                    className="border-b border-border/60 transition-colors last:border-0 hover:bg-[var(--board-hover)]"
                  >
                    <td
                      className={`py-2 pr-3 ${tags.length > 0 ? "pl-2" : ""}`}
                      style={
                        tags.length > 0
                          ? { boxShadow: "inset 2px 0 0 var(--board-warn)" }
                          : undefined
                      }
                    >
                      <button
                        type="button"
                        onClick={() => ctx.openBot(botId)}
                        className="board-focusable flex min-w-0 items-center gap-2 rounded-md text-left"
                      >
                        <BotAvatar
                          color={botColor.get(botId) ?? ""}
                          identity={botId}
                          size={26}
                          className="shrink-0"
                        />
                        <span className="min-w-0">
                          <span className="flex items-center gap-1 font-medium">
                            <span className="truncate">{row.name}</span>
                            <ChevronRight
                              className="size-3.5 shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                          </span>
                          {tags.length > 0 ? (
                            <span className="mt-0.5 flex flex-wrap gap-1">
                              {tags.map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded-full px-1.5 py-px text-[11px] leading-4 font-medium"
                                  style={{
                                    color: "var(--board-warn)",
                                    background:
                                      "color-mix(in srgb, var(--board-warn) 13%, transparent)",
                                  }}
                                >
                                  {anomalyLabel(tag)}
                                </span>
                              ))}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      <span className="block">{formatInteger(metrics.runs)}</span>
                      {runDelta ? (
                        <span
                          className="block text-[11px] leading-4"
                          title={ctx.compareLabel}
                          style={{
                            color:
                              runDelta.tone === "good"
                                ? "var(--board-success)"
                                : runDelta.tone === "bad"
                                  ? "var(--board-danger)"
                                  : "var(--board-axis-text)",
                          }}
                        >
                          {formatSignedPercent(metrics.runs, row.previous?.runs)}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex items-center justify-end gap-2">
                        <span className="tabular-nums">{formatPercent(success)}</span>
                        <span
                          className="h-1 w-12 shrink-0 overflow-hidden rounded-full"
                          style={{ background: "var(--board-track)" }}
                          aria-hidden="true"
                        >
                          <span
                            className="board-bar-fill block h-full rounded-full"
                            style={{
                              width: `${Math.round((success ?? 0) * 100)}%`,
                              background: lowSuccess
                                ? "var(--board-danger)"
                                : "var(--board-success)",
                            }}
                          />
                        </span>
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatSampleDuration(metrics.durationSamples, metrics.durationP50Ms)}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatSampleSpeed(row.runSpeed.n, row.runSpeed.p50)}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatTokens(metrics.tokens.total)}
                    </td>
                    <td
                      className="py-2 text-right tabular-nums"
                      style={metrics.failed > 0 ? { color: "var(--board-danger)" } : undefined}
                    >
                      {formatInteger(metrics.failed)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {filtered.length > 5 ? (
        <button
          type="button"
          onClick={() => setShowAll((current) => !current)}
          className="board-focusable mt-3 w-full rounded-lg border border-border py-2 text-xs text-muted-foreground hover:bg-[var(--board-hover)] hover:text-foreground"
        >
          {showAll ? t`Show fewer (top 5)` : t`Show all ${formatInteger(filtered.length)} bots`}
        </button>
      ) : null}
      <details className="mt-3 text-[11px] text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">
          {t`Column guide & anomaly rules`}
        </summary>
        <dl className="m-0 mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
          {columns.map((column) => (
            <div key={column.key} className="flex min-w-0 gap-1">
              <dt className="shrink-0 text-foreground">{column.label}</dt>
              <dd className="m-0">{column.help}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2">
          {t`Flagged as anomalies: 5+ runs with a success rate under 90%; P90 duration more than 2× the table's median P50; or P50 duration more than 30% slower than the previous period.`}
        </p>
      </details>
    </div>
  );
}
