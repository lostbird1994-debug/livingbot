import { useMemo, useState } from "react";
import type {
  InsightsActivityResponse,
  InsightsSummary,
} from "../../../../../../packages/workbench/src/contracts";
import {
  formatDelta,
  formatDuration,
  formatExact,
  formatInteger,
  formatPercent,
  formatSampleDuration,
  formatTokens,
  shortDay,
  sourceLabel,
  weekdayOf,
} from "../../../lib/insights-format";
import {
  BarList,
  BoardCard,
  BoardNotes,
  EmptyState,
  HeatMap,
  OUTCOME_META,
  Segmented,
  SOURCE_META,
  StackedBars,
  type StackedSeries,
  type StatItem,
  StatStrip,
  seriesColor,
  TooltipRow,
  TooltipTitle,
} from "../board";
import {
  focusDay,
  insightsParams,
  MetricCell,
  summaryQueryKey,
  type TabContext,
  TabState,
  useInsightsData,
} from "./shared";

type HeatMetric = "tokens" | "runs" | "tools";

const HEAT_OPTIONS: { key: HeatMetric; label: string }[] = [
  { key: "tokens", label: "Token" },
  { key: "runs", label: "运行次数" },
  { key: "tools", label: "工具调用" },
];

const TREND_MODES: { key: "outcome" | "source"; label: string }[] = [
  { key: "outcome", label: "按结果" },
  { key: "source", label: "按来源" },
];

export function OverviewTab({ ctx }: { ctx: TabContext }) {
  const summaryQuery = useInsightsData<InsightsSummary>(
    summaryQueryKey(ctx.from, ctx.to, ctx.botId, ctx.source, ctx.day),
    `/api/insights/summary?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source, { day: ctx.day })}`,
  );
  const activityParams = new URLSearchParams({ days: "365" });
  if (ctx.botId) activityParams.set("botId", ctx.botId);
  if (ctx.source !== "all") activityParams.set("source", ctx.source);
  const activityQuery = useInsightsData<InsightsActivityResponse>(
    ["insights", "activity", ctx.botId ?? "", ctx.source],
    `/api/insights/activity?${activityParams.toString()}`,
  );
  const [heatMetric, setHeatMetric] = useState<HeatMetric>("tokens");
  const [trendMode, setTrendMode] = useState<"outcome" | "source">("outcome");

  const summary = summaryQuery.data;
  const activity = activityQuery.data;
  const activityByDay = useMemo(
    () => new Map((activity?.days ?? []).map((day) => [day.day, day])),
    [activity],
  );

  return (
    <TabState query={summaryQuery}>
      {summary ? (
        <div className="space-y-2">
          <OverviewStats summary={summary} compare={ctx.compare} />

          <BoardCard
            title="活跃热力图"
            subtitle="近一年每日活跃度；点某一天进入该日聚焦，再点一次清除"
            action={
              <Segmented
                label="热力图指标"
                options={HEAT_OPTIONS}
                value={heatMetric}
                onChange={setHeatMetric}
                variant="text"
              />
            }
          >
            <HeatMap
              days={(activity?.days ?? []).map((day) => ({
                day: day.day,
                value:
                  heatMetric === "tokens"
                    ? day.tokens
                    : heatMetric === "runs"
                      ? day.runs
                      : day.toolCalls,
              }))}
              metricLabel={
                heatMetric === "tokens" ? "Token" : heatMetric === "runs" ? "运行次数" : "工具调用"
              }
              valueFormat={(value) =>
                heatMetric === "tokens" ? formatTokens(value) : formatInteger(value)
              }
              selectedDay={ctx.day}
              onSelectDay={(day) => focusDay(ctx, day)}
              renderTooltip={(day) => {
                const entry = activityByDay.get(day);
                if (!entry) {
                  return (
                    <>
                      <TooltipTitle>
                        {day} {weekdayOf(day)}
                      </TooltipTitle>
                      <TooltipRow label="当日无记录" value="—" />
                    </>
                  );
                }
                return (
                  <>
                    <TooltipTitle>
                      {day} {weekdayOf(day)}
                    </TooltipTitle>
                    <TooltipRow label="运行" value={`${formatInteger(entry.runs)} 次`} />
                    <TooltipRow
                      label="失败"
                      value={
                        entry.runs > 0
                          ? `${formatInteger(entry.failed)} 次（${formatPercent(entry.failed / entry.runs)}）`
                          : "—"
                      }
                    />
                    <TooltipRow label="Token" value={formatTokens(entry.tokens)} />
                    <TooltipRow
                      label="工具调用"
                      value={`${formatInteger(entry.toolCalls)}（失败 ${formatInteger(entry.toolsFailed)}）`}
                    />
                  </>
                );
              }}
            />
          </BoardCard>

          <DailyTrendCard
            summary={summary}
            compare={ctx.compare}
            mode={trendMode}
            onModeChange={setTrendMode}
            selectedDay={ctx.day}
            onSelectDay={(day) => focusDay(ctx, day)}
          />

          <div className="board-columns grid gap-5 lg:grid-cols-3 lg:gap-0">
            <BoardCard
              className="board-col"
              title="来源构成"
              subtitle={ctx.day ? `仅统计 ${ctx.day}` : "点击来源可筛选全部标签页"}
            >
              <ul className="space-y-3">
                {summary.bySource.map((row, index) => {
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
                        className={`board-focusable block w-full rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-[var(--board-hover)] ${
                          active ? "bg-[var(--board-active-bg)]" : ""
                        }`}
                      >
                        <span className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="font-medium">{sourceLabel(row.source)}</span>
                          <span className="tabular-nums text-muted-foreground">
                            <span className="text-foreground">
                              {formatInteger(row.metrics.runs)} 次
                            </span>{" "}
                            · {formatPercent(share)}
                          </span>
                        </span>
                        <span
                          className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full"
                          style={{ background: "var(--board-track)" }}
                          aria-hidden="true"
                        >
                          <span
                            className="board-bar-fill block h-full rounded-full"
                            style={{
                              width: `${(share * 100).toFixed(1)}%`,
                              background:
                                SOURCE_META.find((meta) => meta.key === row.source)?.color ??
                                "var(--board-series-1)",
                              animationDelay: `${Math.min(index, 8) * 45}ms`,
                            }}
                          />
                        </span>
                        <span className="mt-1.5 flex justify-between text-[11px] text-muted-foreground">
                          <span>成功率 {formatPercent(row.metrics.successRate)}</span>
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
            </BoardCard>

            <BoardCard
              className="board-col"
              title="模型用量"
              subtitle={ctx.day ? `仅统计 ${ctx.day}` : "按 Token 降序"}
            >
              <BarList
                rows={summary.byModel.map((row, index) => ({
                  key: row.key,
                  label: row.label,
                  value: row.slice.total,
                  valueLabel: formatTokens(row.slice.total),
                  share: row.share,
                  color: seriesColor(index),
                  title: `${row.label}：${formatExact(row.slice.total)} Token`,
                }))}
                emptyText="所选区间没有模型用量"
              />
            </BoardCard>

            <BoardCard
              className="board-col"
              title="工具 Top5"
              subtitle={ctx.day ? `仅统计 ${ctx.day}` : "按调用次数"}
            >
              <BarList
                rows={summary.aux.tools.slice(0, 5).map((tool, index) => ({
                  key: tool.name,
                  label: tool.name,
                  value: tool.calls,
                  valueLabel: `${formatInteger(tool.calls)} 次`,
                  share:
                    summary.toolSummary.calls > 0 ? tool.calls / summary.toolSummary.calls : null,
                  color: seriesColor(index),
                }))}
                emptyText="所选区间没有工具调用"
              />
            </BoardCard>
          </div>

          <BoardCard
            title="Bot 表现榜"
            subtitle={ctx.day ? `仅统计 ${ctx.day}` : "点击任一行进入 Bot 详情"}
          >
            <BotBoard rows={summary.breakdown.filter((row) => row.kind === "bot")} ctx={ctx} />
          </BoardCard>

          <details className="board-section">
            <summary className="cursor-pointer text-[13px] leading-5 font-semibold tracking-tight">
              每日数据明细
            </summary>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[560px] text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-[11px] text-muted-foreground">
                    <th className="py-1.5 pr-2 font-normal">日期</th>
                    <th className="py-1.5 pr-2 font-normal">运行</th>
                    <th className="py-1.5 pr-2 font-normal">成功率</th>
                    <th className="py-1.5 pr-2 font-normal">P50</th>
                    <th className="py-1.5 pr-2 font-normal">Token</th>
                    <th className="py-1.5 font-normal">工具调用</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.series.map((point) => {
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

          <BoardNotes notes={summary.aux.notes} />
        </div>
      ) : null}
    </TabState>
  );
}

function OverviewStats({ summary, compare }: { summary: InsightsSummary; compare: boolean }) {
  const { metrics, previous, toolSummary } = summary;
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
  const items: StatItem[] = [
    {
      key: "runs",
      label: "运行次数",
      value: formatInteger(metrics.runs),
      sub: `完成 ${formatInteger(metrics.completed)} · 失败 ${formatInteger(metrics.failed)}`,
      delta: delta(metrics.runs, previous.runs),
    },
    {
      key: "success",
      label: "成功率",
      value: formatPercent(metrics.successRate),
      sub: `已结束 ${formatInteger(metrics.completed + metrics.failed)} 次`,
      delta: delta(metrics.successRate, previous.successRate, {
        unit: "ratio",
        higherIsBetter: true,
      }),
    },
    {
      key: "p50",
      label: "典型耗时 P50",
      value: formatSampleDuration(metrics.durationSamples, metrics.durationP50Ms),
      sub: `${formatInteger(metrics.durationSamples)} 个样本`,
      delta: sampleDelta(
        metrics.durationSamples,
        previous.durationSamples,
        metrics.durationP50Ms,
        previous.durationP50Ms,
      ),
    },
    {
      key: "p90",
      label: "偏慢耗时 P90",
      value: formatSampleDuration(metrics.durationSamples, metrics.durationP90Ms),
      sub: `${formatInteger(metrics.durationSamples)} 个样本`,
      delta: sampleDelta(
        metrics.durationSamples,
        previous.durationSamples,
        metrics.durationP90Ms,
        previous.durationP90Ms,
      ),
    },
    {
      key: "firstResponse",
      label: "首响 P50",
      value: formatSampleDuration(metrics.firstResponseSamples, metrics.firstResponseP50Ms),
      sub: `${formatInteger(metrics.firstResponseSamples)} 个样本`,
      delta: sampleDelta(
        metrics.firstResponseSamples,
        previous.firstResponseSamples,
        metrics.firstResponseP50Ms,
        previous.firstResponseP50Ms,
      ),
    },
    {
      key: "tokens",
      label: "Token 总量",
      value: formatTokens(metrics.tokens.total),
      valueTitle: `${formatExact(metrics.tokens.total)} Token`,
      sub: `模型调用 ${formatInteger(metrics.tokens.calls)} 次`,
      delta: delta(metrics.tokens.total, previous.tokens.total),
    },
    {
      key: "tools",
      label: "工具调用次数",
      value: formatInteger(toolSummary.calls),
      sub: `失败 ${formatInteger(toolSummary.failed)} · ${formatInteger(toolSummary.toolCount)} 个工具`,
      delta: delta(toolSummary.calls, summary.previous.toolCalls),
    },
  ];
  return <StatStrip items={items} />;
}

function DailyTrendCard({
  summary,
  compare,
  mode,
  onModeChange,
  selectedDay,
  onSelectDay,
}: {
  summary: InsightsSummary;
  compare: boolean;
  mode: "outcome" | "source";
  onModeChange: (mode: "outcome" | "source") => void;
  selectedDay: string | null;
  onSelectDay: (day: string) => void;
}) {
  const buckets = summary.series.map((point) => ({
    key: point.day,
    label: shortDay(point.day),
  }));
  const series: StackedSeries[] =
    mode === "outcome"
      ? OUTCOME_META.map((meta) => ({ key: meta.key, label: meta.label, color: meta.color }))
      : SOURCE_META.map((meta) => ({ key: meta.key, label: meta.label, color: meta.color }));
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
      title="每日运行趋势"
      subtitle={
        compare && previousTotals ? "虚线为上一周期同日运行数" : "按天堆叠；点击柱进入该日聚焦"
      }
      action={
        <Segmented
          label="堆叠维度"
          options={TREND_MODES}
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
        formatValue={(value) => `${formatInteger(value)} 次`}
        formatAxis={(value) => formatInteger(value)}
        selectedKey={selectedDay}
        onSelect={onSelectDay}
        ariaLabel="每日运行趋势堆叠柱状图"
        emptyText="所选区间没有运行"
        tooltip={(bucket) => {
          const point = summary.series.find((entry) => entry.day === bucket.key);
          if (!point) return bucket.label;
          return (
            <>
              <TooltipTitle>{point.day}</TooltipTitle>
              {mode === "outcome" ? (
                <>
                  <TooltipRow label="完成" value={formatInteger(point.completed)} />
                  <TooltipRow label="失败" value={formatInteger(point.failed)} />
                  <TooltipRow label="已取消" value={formatInteger(point.cancelled)} />
                  <TooltipRow label="中断" value={formatInteger(point.interrupted)} />
                </>
              ) : (
                <>
                  <TooltipRow label="普通对话" value={formatInteger(point.sources.chat.runs)} />
                  <TooltipRow label="定时任务" value={formatInteger(point.sources.routine.runs)} />
                  <TooltipRow label="委派" value={formatInteger(point.sources.delegation.runs)} />
                </>
              )}
              <TooltipRow label="合计" value={`${formatInteger(point.runs)} 次`} />
              <TooltipRow label="Token" value={formatTokens(point.tokensTotal)} />
            </>
          );
        }}
      />
    </BoardCard>
  );
}

function BotBoard({ rows, ctx }: { rows: InsightsSummary["breakdown"]; ctx: TabContext }) {
  if (!rows.length) {
    return <EmptyState title="所选区间没有 Bot 运行记录" compact />;
  }
  const maxRuns = Math.max(1, ...rows.map((row) => row.metrics.runs));
  return (
    <ul className="space-y-1">
      {rows.map((row) => {
        const delta = ctx.compare ? formatDelta(row.metrics.runs, row.previous?.runs) : null;
        const width = (row.metrics.runs / maxRuns) * 100;
        return (
          <li key={row.id}>
            <button
              type="button"
              onClick={() => ctx.openBot(row.id)}
              className="board-focusable grid w-full grid-cols-2 gap-x-4 gap-y-1.5 rounded-xl px-2 py-2.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)] sm:grid-cols-4 lg:grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,0.8fr))] lg:items-center"
            >
              <span className="col-span-2 min-w-0 sm:col-span-4 lg:col-span-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{row.name}</span>
                  {delta ? (
                    <span
                      className="shrink-0 text-[11px] tabular-nums lg:hidden"
                      style={{
                        color:
                          delta.tone === "good"
                            ? "var(--board-success)"
                            : delta.tone === "bad"
                              ? "var(--board-danger)"
                              : "var(--board-axis-text)",
                      }}
                    >
                      {delta.text.replace("较上期 ", "")}
                    </span>
                  ) : null}
                </span>
                <span
                  className="mt-1.5 block h-1 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--board-track)" }}
                  aria-hidden="true"
                >
                  <span
                    className="board-bar-fill block h-full rounded-full"
                    style={{
                      width: `${width.toFixed(1)}%`,
                      background: "var(--board-series-1)",
                    }}
                  />
                </span>
              </span>
              <MetricCell label="运行次数" value={formatInteger(row.metrics.runs)} />
              <MetricCell label="成功率" value={formatPercent(row.metrics.successRate)} />
              <MetricCell
                label="典型耗时 P50"
                value={formatSampleDuration(row.metrics.durationSamples, row.metrics.durationP50Ms)}
              />
              <MetricCell
                label="Token"
                value={
                  <span className="inline-flex items-center gap-2">
                    {formatTokens(row.metrics.tokens.total)}
                    {delta ? (
                      <span
                        className="hidden text-[11px] lg:inline"
                        style={{
                          color:
                            delta.tone === "good"
                              ? "var(--board-success)"
                              : delta.tone === "bad"
                                ? "var(--board-danger)"
                                : "var(--board-axis-text)",
                        }}
                      >
                        {delta.text.replace("较上期 ", "")}
                      </span>
                    ) : null}
                  </span>
                }
              />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
