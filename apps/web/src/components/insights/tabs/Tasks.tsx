import { ChevronRight, Search, ThumbsDown, ThumbsUp } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type {
  InsightsBreakdownRow,
  InsightsFeedback,
  InsightsRunRow,
  InsightsSummary,
} from "../../../../../../packages/workbench/src/contracts";
import {
  feedbackReasonLabel,
  formatDateTime,
  formatDelta,
  formatDuration,
  formatExact,
  formatInteger,
  formatPercent,
  formatSampleDuration,
  formatSampleSpeed,
  formatSpeed,
  formatSpeedNumber,
  formatTokens,
  MIN_SAMPLES,
  outcomeTone,
  relativeTime,
  shortDay,
  sourceLabel,
} from "../../../lib/insights-format";
import {
  BarList,
  BoardCard,
  BoardNotes,
  EmptyState,
  LineChart,
  OUTCOME_META,
  Segmented,
  SOURCE_META,
  StackedBars,
  type StackedSeries,
  TooltipRow,
  TooltipTitle,
} from "../board";
import {
  formatAxisDuration,
  insightsParams,
  MetricCell,
  MiniStats,
  selectSort,
  summaryQueryKey,
  type TabContext,
  TabState,
  useInsightsData,
} from "./shared";
import { readableError } from "../../../lib/readable-error";

function runHref(run: InsightsRunRow): string {
  return `/app/${run.botId}?m=${encodeURIComponent(`engine:${run.runId}`)}`;
}

function sourceColor(source: "chat" | "routine" | "delegation"): string {
  return SOURCE_META.find((meta) => meta.key === source)?.color ?? "var(--board-series-1)";
}

export function TasksTab({ ctx }: { ctx: TabContext }) {
  const query = useInsightsData<InsightsSummary>(
    summaryQueryKey(ctx.from, ctx.to, ctx.botId, ctx.source, ctx.day),
    `/api/insights/summary?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source, { day: ctx.day })}`,
  );
  const summary = query.data;
  return (
    <TabState query={query}>
      {summary ? <TasksContent summary={summary} ctx={ctx} /> : null}
    </TabState>
  );
}

function TasksContent({ summary, ctx }: { summary: InsightsSummary; ctx: TabContext }) {
  const [nonRoutineMode, setNonRoutineMode] = useState<"chat" | "delegation">("chat");
  return (
    <div className="space-y-4">
      <SourceCompare summary={summary} ctx={ctx} />
      <BoardCard
        title="非定时任务"
        subtitle={
          ctx.day
            ? `仅统计 ${ctx.day}；非定时统计跟随 Bot 筛选，不受来源筛选影响`
            : "非定时统计跟随 Bot 筛选，不受来源筛选影响"
        }
        action={
          <Segmented
            label="非定时类型"
            value={nonRoutineMode}
            onChange={setNonRoutineMode}
            options={[
              { key: "chat", label: "普通对话" },
              { key: "delegation", label: "委派" },
            ]}
            variant="text"
          />
        }
      >
        {nonRoutineMode === "chat" ? (
          <ChatSection summary={summary} ctx={ctx} />
        ) : (
          <DelegationSection summary={summary} />
        )}
      </BoardCard>
      <RoutineBoard rows={summary.breakdown.filter((row) => row.kind === "routine")} ctx={ctx} />
      <EfficiencyTrend summary={summary} compare={ctx.compare} />
      <ProblemRuns summary={summary} />
      <BoardNotes notes={summary.aux.notes} />
    </div>
  );
}

function SourceCompare({ summary, ctx }: { summary: InsightsSummary; ctx: TabContext }) {
  const previousBySource = useMemo(() => {
    const result: Record<
      "chat" | "routine" | "delegation",
      { runs: number; completed: number; failed: number }
    > = {
      chat: { runs: 0, completed: 0, failed: 0 },
      routine: { runs: 0, completed: 0, failed: 0 },
      delegation: { runs: 0, completed: 0, failed: 0 },
    };
    for (const point of summary.previousSeries) {
      for (const source of ["chat", "routine", "delegation"] as const) {
        const counts = point.sources[source];
        result[source].runs += counts.runs;
        result[source].completed += counts.completed;
        result[source].failed += counts.failed;
      }
    }
    return result;
  }, [summary.previousSeries]);

  return (
    <div className="grid gap-4 md:grid-cols-3">
      {summary.bySource.map((row) => {
        const metrics = row.metrics;
        const active = ctx.source === row.source;
        const prev = previousBySource[row.source];
        const prevFinished = prev.completed + prev.failed;
        const prevSuccess = prevFinished > 0 ? prev.completed / prevFinished : null;
        const runsDelta = ctx.compare ? formatDelta(metrics.runs, prev.runs) : null;
        const successDelta = ctx.compare
          ? formatDelta(metrics.successRate, prevSuccess, {
              unit: "ratio",
              higherIsBetter: true,
            })
          : null;
        const avgTools = metrics.runs > 0 ? metrics.toolCalls / metrics.runs : null;
        const tokensPerRun = metrics.runs > 0 ? metrics.tokens.total / metrics.runs : null;
        return (
          <button
            key={row.source}
            type="button"
            aria-pressed={active}
            onClick={() =>
              ctx.updateParams({
                source: active ? null : row.source,
                day: null,
              })
            }
            className={`board-card board-focusable block min-w-0 p-4 text-left transition-colors hover:bg-[var(--board-hover)] ${
              active ? "ring-1 ring-[var(--board-series-1)]" : ""
            }`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium">
                <span
                  className="size-2 shrink-0 rounded-sm"
                  style={{ background: sourceColor(row.source) }}
                  aria-hidden="true"
                />
                {sourceLabel(row.source)}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {active ? "已筛选 · 点击取消" : "点击筛选"}
              </span>
            </span>
            <span className="mt-3 flex items-baseline gap-2">
              <span
                className="font-semibold leading-none tracking-tight tabular-nums"
                style={{ fontSize: "clamp(24px, 2.4vw, 34px)" }}
              >
                {formatInteger(metrics.runs)}
              </span>
              <span className="text-[11px] text-muted-foreground">次运行</span>
            </span>
            {runsDelta ? (
              <span
                className="mt-1 block text-[11px] tabular-nums"
                style={{
                  color:
                    runsDelta.tone === "good"
                      ? "var(--board-success)"
                      : runsDelta.tone === "bad"
                        ? "var(--board-danger)"
                        : "var(--board-axis-text)",
                }}
              >
                {runsDelta.text}
              </span>
            ) : null}
            <span className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
              <span className="min-w-0">
                <span className="block text-[11px] text-muted-foreground">成功率</span>
                <span className="block truncate tabular-nums">
                  {formatPercent(metrics.successRate)}
                </span>
                {successDelta ? (
                  <span
                    className="block truncate text-[11px] tabular-nums"
                    style={{
                      color:
                        successDelta.tone === "good"
                          ? "var(--board-success)"
                          : successDelta.tone === "bad"
                            ? "var(--board-danger)"
                            : "var(--board-axis-text)",
                    }}
                  >
                    {successDelta.text}
                  </span>
                ) : null}
              </span>
              <span className="min-w-0">
                <span className="block text-[11px] text-muted-foreground">典型耗时 P50</span>
                <span className="block truncate tabular-nums">
                  {formatSampleDuration(metrics.durationSamples, metrics.durationP50Ms)}
                </span>
              </span>
              <span className="min-w-0">
                <span className="block text-[11px] text-muted-foreground">首响 P50</span>
                <span className="block truncate tabular-nums">
                  {formatSampleDuration(metrics.firstResponseSamples, metrics.firstResponseP50Ms)}
                </span>
              </span>
              <span className="min-w-0">
                <span className="block text-[11px] text-muted-foreground">平均工具 / 运行</span>
                <span className="block truncate tabular-nums">
                  {avgTools === null ? "—" : avgTools.toFixed(1)}
                </span>
              </span>
              <span className="col-span-2 min-w-0">
                <span className="block text-[11px] text-muted-foreground">Token / 运行</span>
                <span className="block truncate tabular-nums">
                  {tokensPerRun === null ? "—" : formatTokens(Math.round(tokensPerRun))}
                </span>
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ChatSection({ summary, ctx }: { summary: InsightsSummary; ctx: TabContext }) {
  const chat = summary.nonRoutine.chat;
  const points = summary.series;
  const buckets = points.map((point) => ({ key: point.day, label: shortDay(point.day) }));
  const values: Record<string, Record<string, number>> = {};
  for (const point of points) {
    const counts = point.sources.chat;
    values[point.day] = {
      completed: counts.completed,
      failed: counts.failed,
      cancelled: counts.cancelled,
      interrupted: counts.interrupted,
      active: counts.active,
    };
  }
  const series: StackedSeries[] = OUTCOME_META.map((meta) => ({
    key: meta.key,
    label: meta.label,
    color: meta.color,
  }));
  const previousTotals =
    ctx.compare && summary.previousSeries.length === summary.series.length
      ? summary.previousSeries.map(
          (point) =>
            point.sources.chat.completed +
            point.sources.chat.failed +
            point.sources.chat.cancelled +
            point.sources.chat.interrupted +
            point.sources.chat.active,
        )
      : null;
  const feedback = summary.aux.feedback;
  return (
    <div className="space-y-4">
      <MiniStats
        items={[
          {
            key: "conversations",
            label: "对话数",
            value: formatInteger(chat.conversations),
            sub: `提交 ${formatInteger(chat.submissions)} 次`,
          },
          {
            key: "runs",
            label: "普通对话运行",
            value: formatInteger(chat.runs),
            sub: `成功率 ${formatPercent(chat.successRate)}`,
          },
          {
            key: "firstResponse",
            label: "首响 P50",
            value: formatSampleDuration(chat.firstResponseSamples, chat.firstResponseP50Ms),
            sub: `${formatInteger(chat.firstResponseSamples)} 个样本`,
          },
          {
            key: "turns",
            label: "平均每对话轮次",
            value:
              chat.avgTurnsPerConversation === null ? "—" : chat.avgTurnsPerConversation.toFixed(1),
            sub: "提交次数 ÷ 对话数",
          },
          {
            key: "runSpeed",
            label: "轮次吞吐 P50",
            value: formatSampleSpeed(chat.runSpeed.n, chat.runSpeed.p50),
            sub:
              chat.runSpeed.n >= MIN_SAMPLES
                ? `${formatInteger(chat.runSpeed.n)} 次运行`
                : "只计已完成运行",
          },
          {
            key: "tools",
            label: "工具调用 / 运行",
            value: chat.runs > 0 ? (chat.toolCalls / chat.runs).toFixed(1) : "—",
            sub: `共 ${formatInteger(chat.toolCalls)} 次`,
          },
          {
            key: "tokens",
            label: "Token / 运行",
            value: chat.runs > 0 ? formatTokens(Math.round(chat.tokensTotal / chat.runs)) : "—",
            sub: `合计 ${formatTokens(chat.tokensTotal)}`,
          },
          {
            key: "feedback",
            label: "用户反馈",
            value: `赞 ${formatInteger(chat.feedback.up)} · 踩 ${formatInteger(chat.feedback.down)}`,
            sub: `共 ${formatInteger(chat.feedback.up + chat.feedback.down)} 条`,
          },
        ]}
      />

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <div className="min-w-0 rounded-xl border border-border p-3">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">普通对话每日运行</h3>
            <span className="text-[11px] text-muted-foreground">按结果堆叠</span>
          </div>
          <StackedBars
            buckets={buckets}
            series={series}
            values={values}
            previousTotals={previousTotals}
            formatValue={(value) => `${formatInteger(value)} 次`}
            formatAxis={(value) => formatInteger(value)}
            ariaLabel="普通对话每日运行堆叠图"
            emptyText="所选区间没有普通对话运行"
            tooltip={(bucket) => {
              const point = points.find((entry) => entry.day === bucket.key);
              if (!point) return bucket.label;
              const counts = point.sources.chat;
              return (
                <>
                  <TooltipTitle>{point.day}</TooltipTitle>
                  <TooltipRow label="完成" value={formatInteger(counts.completed)} />
                  <TooltipRow label="失败" value={formatInteger(counts.failed)} />
                  <TooltipRow label="已取消" value={formatInteger(counts.cancelled)} />
                  <TooltipRow label="中断" value={formatInteger(counts.interrupted)} />
                  <TooltipRow label="合计" value={`${formatInteger(counts.runs)} 次`} />
                </>
              );
            }}
          />
        </div>
        <div className="min-w-0 rounded-xl border border-border p-3">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">普通对话 Bot 排行</h3>
            <span className="text-[11px] text-muted-foreground">点击进入 Bot 详情</span>
          </div>
          <BarList
            emptyText="所选区间没有普通对话运行"
            onRowClickLabel="查看 Bot"
            rows={chat.byBot.map((row) => ({
              key: row.botId,
              label: row.botName,
              value: row.runs,
              valueLabel: `${formatInteger(row.runs)} 次`,
              share: chat.runs > 0 ? row.runs / chat.runs : null,
              title: row.botName,
              sublabel: `成功率 ${formatPercent(row.successRate)} · 首响 ${
                row.firstResponseSamples > 0
                  ? formatSampleDuration(row.firstResponseSamples, row.firstResponseP50Ms)
                  : "—"
              } · Token ${formatTokens(row.tokensTotal)}`,
              onClick: () => ctx.openBot(row.botId),
            }))}
          />
        </div>
      </div>

      <div className="rounded-xl border border-border p-3">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h3 className="text-xs font-medium">最近反馈</h3>
          <span className="text-[11px] text-muted-foreground">
            赞 {formatInteger(feedback.up)} · 踩 {formatInteger(feedback.down)}
          </span>
        </div>
        <FeedbackList feedback={feedback} />
      </div>
    </div>
  );
}

function FeedbackList({ feedback }: { feedback: InsightsFeedback }) {
  if (feedback.up + feedback.down === 0) {
    return <p className="py-2 text-xs text-muted-foreground">所选区间暂无反馈记录</p>;
  }
  return (
    <ul className="divide-y divide-border/60">
      {feedback.recent.map((entry, index) => (
        <li key={`${entry.createdAt}:${index}`} className="py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {entry.sentiment === "up" ? (
              <ThumbsUp className="size-3.5 shrink-0 text-success" aria-hidden />
            ) : (
              <ThumbsDown className="size-3.5 shrink-0 text-destructive" aria-hidden />
            )}
            <span className="font-medium">{entry.sentiment === "up" ? "赞" : "踩"}</span>
            <span className="text-[11px] text-muted-foreground">
              {entry.botName ? `${entry.botName} · ` : ""}
              {formatDateTime(entry.createdAt)}
            </span>
          </div>
          {entry.reasons.length > 0 ? (
            <p className="mt-1 break-words text-[11px] text-muted-foreground">
              {entry.reasons.map(feedbackReasonLabel).join("、")}
            </p>
          ) : null}
          {entry.note ? <p className="mt-1 break-words">{entry.note}</p> : null}
        </li>
      ))}
    </ul>
  );
}

function DelegationSection({ summary }: { summary: InsightsSummary }) {
  const delegation = summary.nonRoutine.delegation;
  const sourceMetrics = summary.bySource.find((row) => row.source === "delegation")?.metrics;
  const completed = delegation.executors.reduce((sum, row) => sum + row.completed, 0);
  const failed = delegation.executors.reduce((sum, row) => sum + row.failed, 0);
  const finished = completed + failed;
  const successRate = sourceMetrics?.successRate ?? (finished > 0 ? completed / finished : null);
  return (
    <div className="space-y-4">
      <MiniStats
        items={[
          {
            key: "runs",
            label: "委派次数",
            value: formatInteger(delegation.runs),
            sub: `完成 ${formatInteger(completed)} · 失败 ${formatInteger(failed)}`,
          },
          { key: "success", label: "成功率", value: formatPercent(successRate) },
          {
            key: "p50",
            label: "典型耗时 P50",
            value: sourceMetrics
              ? formatSampleDuration(sourceMetrics.durationSamples, sourceMetrics.durationP50Ms)
              : "—",
          },
          {
            key: "bots",
            label: "涉及 Bot 数",
            value: formatInteger(delegation.bots),
          },
        ]}
      />
      {delegation.runs > 0 && delegation.runs < MIN_SAMPLES ? (
        <p className="text-xs text-muted-foreground">
          当前仅有 {formatInteger(delegation.runs)}{" "}
          次委派，样本不足，以下分布仅供参考，随数据积累会自动更新。
        </p>
      ) : null}
      <div>
        <h3 className="mb-2 text-xs font-medium">执行器分布</h3>
        <BarList
          emptyText="所选区间没有委派运行"
          rows={delegation.executors.map((row) => ({
            key: row.executor,
            label: row.executor,
            value: row.runs,
            valueLabel: `${formatInteger(row.runs)} 次`,
            share: delegation.runs > 0 ? row.runs / delegation.runs : null,
            sublabel: `完成 ${formatInteger(row.completed)} · 失败 ${formatInteger(row.failed)} · 成功率 ${formatPercent(row.successRate)}`,
          }))}
        />
      </div>
    </div>
  );
}

type RoutineSort = "runs" | "success" | "p50" | "failed" | "retries";

const ROUTINE_SORT_OPTIONS: { key: RoutineSort; label: string }[] = [
  { key: "runs", label: "运行次数" },
  { key: "success", label: "成功率" },
  { key: "p50", label: "典型耗时 P50" },
  { key: "failed", label: "失败次数" },
  { key: "retries", label: "重试次数" },
];

function routineSortValue(row: InsightsBreakdownRow, sort: RoutineSort): number {
  const metrics = row.metrics;
  if (sort === "runs") return metrics.runs;
  if (sort === "success") return metrics.successRate ?? -1;
  if (sort === "p50") return metrics.durationP50Ms ?? Number.POSITIVE_INFINITY;
  if (sort === "failed") return metrics.failed;
  return metrics.retries;
}

function RoutineBoard({ rows, ctx }: { rows: InsightsBreakdownRow[]; ctx: TabContext }) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<RoutineSort>("runs");
  const visible = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return [...rows]
      .filter(
        (row) =>
          !keyword ||
          row.name.toLowerCase().includes(keyword) ||
          row.botName.toLowerCase().includes(keyword),
      )
      .sort(
        (a, b) =>
          routineSortValue(b, sort) - routineSortValue(a, sort) || b.metrics.runs - a.metrics.runs,
      );
  }, [rows, search, sort]);

  return (
    <BoardCard
      title="定时任务榜"
      subtitle={ctx.day ? `仅统计 ${ctx.day}` : "点击任一行进入例程详情"}
      action={
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索例程或 Bot"
              aria-label="搜索定时任务"
              className="board-input w-36 pl-7 text-xs sm:w-44"
            />
          </label>
          {selectSort("定时任务排序", sort, ROUTINE_SORT_OPTIONS, setSort)}
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState title="所选区间没有定时任务运行" compact />
      ) : visible.length === 0 ? (
        <EmptyState title="没有匹配的定时任务" hint="换个关键词试试" compact />
      ) : (
        <>
          <div className="mb-1 hidden grid-cols-[minmax(0,1.8fr)_repeat(9,minmax(0,0.72fr))] gap-x-3 px-1 text-[10px] text-faint-foreground lg:grid">
            <span>例程 / 所属 Bot</span>
            <span>运行</span>
            <span>成功率</span>
            <span>P50</span>
            <span>P90</span>
            <span>首响 P50</span>
            <span>工具</span>
            <span>失败</span>
            <span>重试</span>
            <span>较上期</span>
          </div>
          <ul className="space-y-1">
            {visible.map((row) => {
              const metrics = row.metrics;
              const delta = ctx.compare ? formatDelta(metrics.runs, row.previous?.runs) : null;
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => ctx.openRoutine(row.id)}
                    className="board-focusable grid w-full grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl px-2 py-2.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)] sm:grid-cols-3 lg:grid-cols-[minmax(0,1.8fr)_repeat(9,minmax(0,0.72fr))] lg:items-center"
                  >
                    <span className="col-span-2 min-w-0 sm:col-span-3 lg:col-span-1">
                      <span className="block truncate font-medium">{row.name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {row.botName}
                      </span>
                    </span>
                    <MetricCell label="运行" value={formatInteger(metrics.runs)} />
                    <MetricCell label="成功率" value={formatPercent(metrics.successRate)} />
                    <MetricCell
                      label="P50"
                      value={formatSampleDuration(metrics.durationSamples, metrics.durationP50Ms)}
                    />
                    <MetricCell
                      label="P90"
                      value={formatSampleDuration(metrics.durationSamples, metrics.durationP90Ms)}
                    />
                    <MetricCell
                      label="首响 P50"
                      value={formatSampleDuration(
                        metrics.firstResponseSamples,
                        metrics.firstResponseP50Ms,
                      )}
                    />
                    <MetricCell label="工具" value={formatInteger(metrics.toolCalls)} />
                    <MetricCell
                      label="失败"
                      value={
                        <span className={metrics.failed > 0 ? "text-destructive" : undefined}>
                          {formatInteger(metrics.failed)}
                        </span>
                      }
                    />
                    <MetricCell label="重试" value={formatInteger(metrics.retries)} />
                    <MetricCell
                      label="较上期"
                      value={
                        delta ? (
                          <span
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
                        ) : (
                          "—"
                        )
                      }
                    />
                  </button>
                </li>
              );
            })}
          </ul>
          {visible.length > 12 ? (
            <p className="mt-2 px-1 text-[11px] text-muted-foreground">
              共 {formatInteger(visible.length)} 个例程，可用搜索缩小范围。
            </p>
          ) : null}
        </>
      )}
    </BoardCard>
  );
}

type EfficiencyMetric = "p50" | "p90" | "firstResponse" | "queue" | "tools" | "runSpeed";

const EFFICIENCY_METRICS: { key: EfficiencyMetric; label: string }[] = [
  { key: "p50", label: "典型耗时 P50" },
  { key: "p90", label: "偏慢耗时 P90" },
  { key: "firstResponse", label: "首响 P50" },
  { key: "queue", label: "排队等待 P50" },
  { key: "tools", label: "工具调用" },
  { key: "runSpeed", label: "轮次吞吐 Tok/S" },
];

function EfficiencyTrend({ summary, compare }: { summary: InsightsSummary; compare: boolean }) {
  const [metric, setMetric] = useState<EfficiencyMetric>("p50");
  const labels = summary.series.map((point) => shortDay(point.day));
  const pick = (point: InsightsSummary["series"][number], key: EfficiencyMetric): number | null => {
    if (key === "p50") return point.durationP50Ms;
    if (key === "p90") return point.durationP90Ms;
    if (key === "firstResponse") return point.firstResponseP50Ms;
    if (key === "queue") return point.queueP50Ms;
    if (key === "tools") return point.toolCalls;
    return point.runSpeedN >= MIN_SAMPLES ? point.runSpeedP50 : null;
  };
  const current = summary.series.map((point) => pick(point, metric));
  const previous =
    compare && summary.previousSeries.length === summary.series.length
      ? summary.previousSeries.map((point) => pick(point, metric))
      : null;
  const isDuration =
    metric === "p50" || metric === "p90" || metric === "firstResponse" || metric === "queue";
  const formatValue = (value: number) => {
    if (isDuration) return formatDuration(value);
    if (metric === "tools") return `${formatInteger(value)} 次`;
    return formatSpeed(value);
  };
  const formatAxis = (value: number) => {
    if (isDuration) return formatAxisDuration(value);
    if (metric === "tools") return formatInteger(value);
    return formatSpeedNumber(value);
  };
  const metricLabel = EFFICIENCY_METRICS.find((entry) => entry.key === metric)?.label ?? "";
  const series = [
    {
      key: "current",
      label: metricLabel,
      color: "var(--board-series-1)",
      values: current,
    },
    ...(previous
      ? [
          {
            key: "previous",
            label: "上一周期",
            color: "var(--board-axis-text)",
            values: previous,
            dashed: true,
          },
        ]
      : []),
  ];
  return (
    <BoardCard
      title="效率趋势"
      subtitle={
        metric === "runSpeed"
          ? "轮次吞吐 = 运行输出 token ÷ 运行耗时（只计已完成运行，含工具等待）"
          : compare && previous
            ? "虚线为上一周期同日数据"
            : "按天统计所选指标"
      }
      action={
        <Segmented
          label="效率指标"
          options={EFFICIENCY_METRICS}
          value={metric}
          onChange={setMetric}
          variant="text"
        />
      }
    >
      <LineChart
        labels={labels}
        series={series}
        ariaLabel={`效率趋势：${metricLabel}`}
        formatValue={formatValue}
        formatAxis={formatAxis}
        emptyText="所选区间没有该指标数据"
        tooltip={(index) => {
          const point = summary.series[index];
          if (!point) return labels[index] ?? "";
          const value = current[index];
          return (
            <>
              <TooltipTitle>{point.day}</TooltipTitle>
              <TooltipRow
                label={metricLabel}
                value={value === null || value === undefined ? "样本不足" : formatValue(value)}
              />
              {metric === "runSpeed" ? (
                <TooltipRow label="有效运行" value={`${formatInteger(point.runSpeedN)} 次`} />
              ) : null}
              {previous ? (
                <TooltipRow
                  label="上一周期"
                  value={previous[index] == null ? "—" : formatValue(previous[index])}
                />
              ) : null}
            </>
          );
        }}
      />
    </BoardCard>
  );
}

function ProblemRuns({ summary }: { summary: InsightsSummary }) {
  const slowest = summary.aux.slowest.slice(0, 5);
  const failures = summary.aux.failures.slice(0, 5);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <BoardCard title="最慢 Top5" subtitle="点击任一条打开对应会话并定位到该次运行">
        <RunTopList runs={slowest} emptyText="所选区间没有已结束的运行" />
      </BoardCard>
      <BoardCard title="失败 Top5" subtitle="点击任一条打开对应会话并定位到该次运行">
        <RunTopList runs={failures} emptyText="所选区间没有失败的运行" showError />
      </BoardCard>
    </div>
  );
}

function RunTopList({
  runs,
  emptyText,
  showError = false,
}: {
  runs: InsightsRunRow[];
  emptyText: string;
  showError?: boolean;
}) {
  if (!runs.length) return <EmptyState title={emptyText} compact />;
  return (
    <ul className="divide-y divide-border/60">
      {runs.map((run) => (
        <li key={run.runId}>
          <Link
            to={runHref(run)}
            className="board-focusable flex items-start gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 text-xs transition-colors hover:bg-[var(--board-hover)]"
          >
            <span className={`mt-0.5 w-10 shrink-0 text-[11px] ${outcomeTone(run.outcome)}`}>
              {run.outcome === "completed" ? "完成" : "失败"}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{run.title || "未命名运行"}</span>
              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                {run.routineName ? `${run.routineName} · ${run.botName}` : run.botName} ·{" "}
                {sourceLabel(run.source)} · {relativeTime(run.createdAt)}
              </span>
              {showError && run.error ? (
                <span className="mt-0.5 line-clamp-2 block break-words text-[11px] text-destructive">
                  {readableError(run.error)}
                </span>
              ) : null}
            </span>
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground">
              <span
                title={run.durationMs !== null ? `${formatExact(run.durationMs)} ms` : undefined}
              >
                {formatDuration(run.durationMs)}
              </span>
              <ChevronRight className="size-3.5" aria-hidden />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
