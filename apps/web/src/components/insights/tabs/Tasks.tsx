import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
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
  formatSignedPercent,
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
  EmptyAction,
  EmptyState,
  LineChart,
  outcomeMeta,
  Segmented,
  sourceMeta,
  StackedBars,
  type StackedSeries,
  termHint,
  TooltipRow,
  TooltipTitle,
} from "../board";
import { useStickyState } from "../../../lib/insights-sticky";
import {
  focusRangeOf,
  formatAxisDuration,
  insightsParams,
  MetricCell,
  MiniStats,
  pointInRange,
  selectSort,
  summaryQueryKey,
  type TabContext,
  TabState,
  trendParams,
  useInsightsData,
} from "./shared";
import { readableError } from "../../../lib/readable-error";

function runHref(run: InsightsRunRow): string {
  return `/app/${run.botId}?m=${encodeURIComponent(`engine:${run.runId}`)}`;
}

function sourceColor(source: "chat" | "routine" | "delegation"): string {
  return sourceMeta().find((meta) => meta.key === source)?.color ?? "var(--board-series-1)";
}

export function TasksTab({ ctx }: { ctx: TabContext }) {
  const query = useInsightsData<InsightsSummary>(
    summaryQueryKey(ctx.from, ctx.to, ctx.botId, ctx.source, ctx.day, ctx.trendFrom),
    `/api/insights/summary?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source, {
      day: ctx.day,
      ...trendParams(ctx.trendFrom),
    })}`,
  );
  const summary = query.data;
  return (
    <TabState query={query}>
      {summary ? <TasksContent summary={summary} ctx={ctx} /> : null}
    </TabState>
  );
}

function TasksContent({ summary, ctx }: { summary: InsightsSummary; ctx: TabContext }) {
  const { t } = useLingui();
  const [nonRoutineMode, setNonRoutineMode] = useStickyState<"chat" | "delegation">(
    "tasks.nonRoutineMode",
    "chat",
  );
  return (
    <div className="space-y-4">
      <SourceCompare summary={summary} ctx={ctx} />
      <BoardCard
        title={t`Non-routine runs`}
        subtitle={
          ctx.day
            ? t`Counting ${ctx.day} only; non-routine stats follow the Bot filter, not the source filter`
            : t`Non-routine stats follow the Bot filter, not the source filter`
        }
        action={
          <Segmented
            label={t`Non-routine type`}
            value={nonRoutineMode}
            onChange={setNonRoutineMode}
            options={[
              { key: "chat", label: t`Chat` },
              { key: "delegation", label: t`Delegation` },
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
      <EfficiencyTrend summary={summary} compare={ctx.compare} from={ctx.from} to={ctx.to} />
      <ProblemRuns summary={summary} />
      <BoardNotes notes={summary.aux.notes} />
    </div>
  );
}

function SourceCompare({ summary, ctx }: { summary: InsightsSummary; ctx: TabContext }) {
  const { t } = useLingui();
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
                {active ? t`Filtered · click to clear` : t`Click to filter`}
              </span>
            </span>
            <span className="mt-3 flex items-baseline gap-2">
              <span
                className="font-semibold leading-none tracking-tight tabular-nums"
                style={{ fontSize: "clamp(24px, 2.4vw, 34px)" }}
              >
                {formatInteger(metrics.runs)}
              </span>
              <span className="text-[11px] text-muted-foreground">{t`runs`}</span>
            </span>
            {runsDelta ? (
              <span
                className="mt-1 block text-[11px] tabular-nums"
                title={ctx.compareLabel}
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
                <span className="block text-[11px] text-muted-foreground">{t`Success rate`}</span>
                <span className="block truncate tabular-nums">
                  {formatPercent(metrics.successRate)}
                </span>
                {successDelta ? (
                  <span
                    className="block truncate text-[11px] tabular-nums"
                    title={ctx.compareLabel}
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
                <span className="block text-[11px] text-muted-foreground" title={termHint("p50")}>
                  {t`Typical duration P50`}
                </span>
                <span className="block truncate tabular-nums">
                  {formatSampleDuration(metrics.durationSamples, metrics.durationP50Ms)}
                </span>
              </span>
              <span className="min-w-0">
                <span
                  className="block text-[11px] text-muted-foreground"
                  title={termHint("firstResponse")}
                >
                  {t`First response P50`}
                </span>
                <span className="block truncate tabular-nums">
                  {formatSampleDuration(metrics.firstResponseSamples, metrics.firstResponseP50Ms)}
                </span>
              </span>
              <span className="min-w-0">
                <span className="block text-[11px] text-muted-foreground">
                  {t`Avg tools / run`}
                </span>
                <span className="block truncate tabular-nums">
                  {avgTools === null ? "—" : avgTools.toFixed(1)}
                </span>
              </span>
              <span className="col-span-2 min-w-0">
                <span className="block text-[11px] text-muted-foreground">{t`Token / run`}</span>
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
  const { t } = useLingui();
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
  const series: StackedSeries[] = outcomeMeta().map((meta) => ({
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
            label: t`Conversations`,
            value: formatInteger(chat.conversations),
            sub: t`${formatInteger(chat.submissions)} submissions`,
          },
          {
            key: "runs",
            label: t`Chat runs`,
            value: formatInteger(chat.runs),
            sub: t`Success rate ${formatPercent(chat.successRate)}`,
          },
          {
            key: "firstResponse",
            label: t`First response P50`,
            value: formatSampleDuration(chat.firstResponseSamples, chat.firstResponseP50Ms),
            sub: t`${formatInteger(chat.firstResponseSamples)} samples`,
          },
          {
            key: "turns",
            label: t`Avg turns per conversation`,
            value:
              chat.avgTurnsPerConversation === null ? "—" : chat.avgTurnsPerConversation.toFixed(1),
            sub: t`Submissions ÷ conversations`,
          },
          {
            key: "runSpeed",
            label: t`Turn throughput P50`,
            value: formatSampleSpeed(chat.runSpeed.n, chat.runSpeed.p50),
            sub:
              chat.runSpeed.n >= MIN_SAMPLES
                ? t`${formatInteger(chat.runSpeed.n)} runs`
                : t`Completed runs only`,
          },
          {
            key: "tools",
            label: t`Tool calls / run`,
            value: chat.runs > 0 ? (chat.toolCalls / chat.runs).toFixed(1) : "—",
            sub: t`${formatInteger(chat.toolCalls)} total`,
          },
          {
            key: "tokens",
            label: t`Token / run`,
            value: chat.runs > 0 ? formatTokens(Math.round(chat.tokensTotal / chat.runs)) : "—",
            sub: t`${formatTokens(chat.tokensTotal)} total`,
          },
          {
            key: "feedback",
            label: t`User feedback`,
            value: t`${formatInteger(chat.feedback.up)} up · ${formatInteger(chat.feedback.down)} down`,
            sub: t`${formatInteger(chat.feedback.up + chat.feedback.down)} in total`,
          },
        ]}
      />

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <div className="min-w-0 rounded-xl border border-border p-3">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">{t`Daily chat runs`}</h3>
            <span className="text-[11px] text-muted-foreground">{t`Stacked by outcome`}</span>
          </div>
          <StackedBars
            buckets={buckets}
            series={series}
            values={values}
            previousTotals={previousTotals}
            formatValue={(value) => t`${formatInteger(value)} runs`}
            formatAxis={(value) => formatInteger(value)}
            dimmed={(key) => {
              const point = points.find((entry) => entry.day === key);
              return point ? !pointInRange(point, ctx.from, ctx.to) : false;
            }}
            ariaLabel={t`Daily chat runs, stacked by outcome`}
            emptyText={t`No chat runs in this range`}
            tooltip={(bucket) => {
              const point = points.find((entry) => entry.day === bucket.key);
              if (!point) return bucket.label;
              const counts = point.sources.chat;
              return (
                <>
                  <TooltipTitle>{point.day}</TooltipTitle>
                  <TooltipRow label={t`Completed`} value={formatInteger(counts.completed)} />
                  <TooltipRow label={t`Failed`} value={formatInteger(counts.failed)} />
                  <TooltipRow label={t`Cancelled`} value={formatInteger(counts.cancelled)} />
                  <TooltipRow label={t`Interrupted`} value={formatInteger(counts.interrupted)} />
                  <TooltipRow
                    label={t`Total`}
                    value={t`${formatInteger(counts.runs)} runs`}
                  />
                </>
              );
            }}
          />
        </div>
        <div className="min-w-0 rounded-xl border border-border p-3">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">{t`Chat bots ranking`}</h3>
          </div>
          <BarList
            emptyText={t`No chat runs in this range`}
            onRowClickLabel={t`View bot`}
            rows={chat.byBot.map((row) => ({
              key: row.botId,
              label: row.botName,
              value: row.runs,
              valueLabel: t`${formatInteger(row.runs)} runs`,
              share: chat.runs > 0 ? row.runs / chat.runs : null,
              title: row.botName,
              sublabel: t`Success rate ${formatPercent(row.successRate)} · First response ${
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
          <h3 className="text-xs font-medium">{t`Recent feedback`}</h3>
          <span className="text-[11px] text-muted-foreground">
            {t`${formatInteger(feedback.up)} up · ${formatInteger(feedback.down)} down`}
          </span>
        </div>
        <FeedbackList feedback={feedback} />
      </div>
    </div>
  );
}

function FeedbackList({ feedback }: { feedback: InsightsFeedback }) {
  const { t } = useLingui();
  if (feedback.up + feedback.down === 0) {
    return <p className="py-2 text-xs text-muted-foreground">{t`No feedback in this range`}</p>;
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
            <span className="font-medium">
              {entry.sentiment === "up" ? t`Up` : t`Down`}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {entry.botName ? `${entry.botName} · ` : ""}
              {formatDateTime(entry.createdAt)}
            </span>
          </div>
          {entry.reasons.length > 0 ? (
            <p className="mt-1 break-words text-[11px] text-muted-foreground">
              {entry.reasons.map(feedbackReasonLabel).join(t`、`)}
            </p>
          ) : null}
          {entry.note ? <p className="mt-1 break-words">{entry.note}</p> : null}
        </li>
      ))}
    </ul>
  );
}

function DelegationSection({ summary }: { summary: InsightsSummary }) {
  const { t } = useLingui();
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
            label: t`Delegations`,
            value: formatInteger(delegation.runs),
            sub: t`${formatInteger(completed)} completed · ${formatInteger(failed)} failed`,
          },
          { key: "success", label: t`Success rate`, value: formatPercent(successRate) },
          {
            key: "p50",
            label: t`Typical duration P50`,
            value: sourceMetrics
              ? formatSampleDuration(sourceMetrics.durationSamples, sourceMetrics.durationP50Ms)
              : "—",
          },
          {
            key: "bots",
            label: t`Bots involved`,
            value: formatInteger(delegation.bots),
          },
        ]}
      />
      {delegation.runs > 0 && delegation.runs < MIN_SAMPLES ? (
        <p className="text-xs text-muted-foreground">
          {t`Only ${formatInteger(delegation.runs)} delegations so far — the sample is too small, so the breakdown below is for reference and will update as data builds up.`}
        </p>
      ) : null}
      <div>
        <h3 className="mb-2 text-xs font-medium">{t`Executor breakdown`}</h3>
        <BarList
          emptyText={t`No delegations in this range`}
          rows={delegation.executors.map((row) => ({
            key: row.executor,
            label: row.executor,
            value: row.runs,
            valueLabel: t`${formatInteger(row.runs)} runs`,
            share: delegation.runs > 0 ? row.runs / delegation.runs : null,
            sublabel: t`${formatInteger(row.completed)} completed · ${formatInteger(row.failed)} failed · Success rate ${formatPercent(row.successRate)}`,
          }))}
        />
      </div>
    </div>
  );
}

type RoutineSort = "runs" | "success" | "p50" | "failed" | "retries";

function routineSortValue(row: InsightsBreakdownRow, sort: RoutineSort): number {
  const metrics = row.metrics;
  if (sort === "runs") return metrics.runs;
  if (sort === "success") return metrics.successRate ?? -1;
  if (sort === "p50") return metrics.durationP50Ms ?? Number.POSITIVE_INFINITY;
  if (sort === "failed") return metrics.failed;
  return metrics.retries;
}

function RoutineBoard({ rows, ctx }: { rows: InsightsBreakdownRow[]; ctx: TabContext }) {
  const { t } = useLingui();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useStickyState<RoutineSort>("tasks.routineSort", "runs");
  const sortOptions: { key: RoutineSort; label: string }[] = [
    { key: "runs", label: t`Runs` },
    { key: "success", label: t`Success rate` },
    { key: "p50", label: t`Typical duration P50` },
    { key: "failed", label: t`Failures` },
    { key: "retries", label: t`Retries` },
  ];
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
      title={t`Scheduled task ranking`}
      subtitle={ctx.day ? t`Counting ${ctx.day} only` : undefined}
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
              placeholder={t`Search scheduled tasks or bots`}
              aria-label={t`Search scheduled tasks`}
              className="board-input w-36 pl-7 text-xs sm:w-44"
            />
          </label>
          {selectSort(t`Sort scheduled tasks`, sort, sortOptions, setSort)}
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          title={t`No scheduled task runs in this range`}
          compact
          action={<EmptyAction onClick={() => ctx.setRange("30d")}>{t`Switch to last 30 days`}</EmptyAction>}
        />
      ) : visible.length === 0 ? (
        <EmptyState
          title={t`No matching scheduled tasks`}
          hint={t`Try another keyword`}
          compact
        />
      ) : (
        <>
          <div className="mb-1 hidden grid-cols-[minmax(0,1.8fr)_repeat(9,minmax(0,0.72fr))] gap-x-3 px-1 text-[11px] text-muted-foreground lg:grid">
            <span>{t`Scheduled task / Bot`}</span>
            <span>{t`Runs`}</span>
            <span>{t`Success rate`}</span>
            <span title={termHint("p50")}>P50</span>
            <span title={termHint("p90")}>P90</span>
            <span title={termHint("firstResponse")}>{t`First response P50`}</span>
            <span>{t`Tools`}</span>
            <span>{t`Failed`}</span>
            <span>{t`Retries`}</span>
            <span title={ctx.compareLabel}>{t`vs previous`}</span>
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
                    className="board-focusable relative grid w-full grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl py-2.5 pr-7 pl-2 text-left text-xs transition-colors hover:bg-[var(--board-hover)] sm:grid-cols-3 lg:grid-cols-[minmax(0,1.8fr)_repeat(9,minmax(0,0.72fr))] lg:items-center"
                  >
                    <span className="col-span-2 min-w-0 sm:col-span-3 lg:col-span-1">
                      <span className="block truncate font-medium">{row.name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {row.botName}
                      </span>
                    </span>
                    <MetricCell label={t`Runs`} value={formatInteger(metrics.runs)} />
                    <MetricCell label={t`Success rate`} value={formatPercent(metrics.successRate)} />
                    <MetricCell
                      label="P50"
                      value={formatSampleDuration(metrics.durationSamples, metrics.durationP50Ms)}
                    />
                    <MetricCell
                      label="P90"
                      value={formatSampleDuration(metrics.durationSamples, metrics.durationP90Ms)}
                    />
                    <MetricCell
                      label={t`First response P50`}
                      value={formatSampleDuration(
                        metrics.firstResponseSamples,
                        metrics.firstResponseP50Ms,
                      )}
                    />
                    <MetricCell label={t`Tools`} value={formatInteger(metrics.toolCalls)} />
                    <MetricCell
                      label={t`Failed`}
                      value={
                        <span className={metrics.failed > 0 ? "text-destructive" : undefined}>
                          {formatInteger(metrics.failed)}
                        </span>
                      }
                    />
                    <MetricCell label={t`Retries`} value={formatInteger(metrics.retries)} />
                    <MetricCell
                      label={t`vs previous`}
                      value={
                        delta ? (
                          <span
                            title={ctx.compareLabel}
                            style={{
                              color:
                                delta.tone === "good"
                                  ? "var(--board-success)"
                                  : delta.tone === "bad"
                                    ? "var(--board-danger)"
                                    : "var(--board-axis-text)",
                            }}
                          >
                            {formatSignedPercent(metrics.runs, row.previous?.runs)}
                          </span>
                        ) : (
                          "—"
                        )
                      }
                    />
                    <ChevronRight
                      className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
          {visible.length > 12 ? (
            <p className="mt-2 px-1 text-[11px] text-muted-foreground">
              {t`${formatInteger(visible.length)} scheduled tasks — use search to narrow down.`}
            </p>
          ) : null}
        </>
      )}
    </BoardCard>
  );
}

type EfficiencyMetric = "p50" | "p90" | "firstResponse" | "queue" | "tools" | "runSpeed";

function EfficiencyTrend({
  summary,
  compare,
  from,
  to,
}: {
  summary: InsightsSummary;
  compare: boolean;
  from: number;
  to: number;
}) {
  const { t } = useLingui();
  const [metric, setMetric] = useStickyState<EfficiencyMetric>("tasks.efficiencyMetric", "p50");
  const efficiencyMetrics: { key: EfficiencyMetric; label: string }[] = [
    { key: "p50", label: t`Typical duration P50` },
    { key: "p90", label: t`Slow tail P90` },
    { key: "firstResponse", label: t`First response P50` },
    { key: "queue", label: t`Queue wait P50` },
    { key: "tools", label: t`Tool calls` },
    { key: "runSpeed", label: t`Turn throughput Tok/S` },
  ];
  const labels = summary.series.map((point) => shortDay(point.day));
  const focusRange = focusRangeOf(summary.series, from, to);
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
    if (metric === "tools") return t`${formatInteger(value)} calls`;
    return formatSpeed(value);
  };
  const formatAxis = (value: number) => {
    if (isDuration) return formatAxisDuration(value);
    if (metric === "tools") return formatInteger(value);
    return formatSpeedNumber(value);
  };
  const metricLabel = efficiencyMetrics.find((entry) => entry.key === metric)?.label ?? "";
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
            label: t`Previous period`,
            color: "var(--board-axis-text)",
            values: previous,
            dashed: true,
          },
        ]
      : []),
  ];
  return (
    <BoardCard
      title={t`Efficiency trends`}
      subtitle={
        metric === "runSpeed"
          ? t`Turn throughput = output tokens ÷ run duration (completed runs only, tool wait included)`
          : focusRange
            ? t`Daily totals for the selected metric${compare && previous ? "; dashed line is the same day last period; shaded area is the selected range" : "; shaded area is the selected range"}`
            : compare && previous
              ? t`Dashed line is the same day last period`
              : t`Daily totals for the selected metric`
      }
      action={
        <Segmented
          label={t`Efficiency metric`}
          options={efficiencyMetrics}
          value={metric}
          onChange={setMetric}
          variant="text"
        />
      }
    >
      <LineChart
        labels={labels}
        series={series}
        focusRange={focusRange}
        ariaLabel={t`Efficiency trends: ${metricLabel}`}
        formatValue={formatValue}
        formatAxis={formatAxis}
        emptyText={t`No data for this metric in this range`}
        tooltip={(index) => {
          const point = summary.series[index];
          if (!point) return labels[index] ?? "";
          const value = current[index];
          return (
            <>
              <TooltipTitle>{point.day}</TooltipTitle>
              <TooltipRow
                label={metricLabel}
                value={value === null || value === undefined ? t`Not enough samples` : formatValue(value)}
              />
              {metric === "runSpeed" ? (
                <TooltipRow
                  label={t`Valid runs`}
                  value={t`${formatInteger(point.runSpeedN)} runs`}
                />
              ) : null}
              {previous ? (
                <TooltipRow
                  label={t`Previous period`}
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
  const { t } = useLingui();
  const slowest = summary.aux.slowest.slice(0, 5);
  const failures = summary.aux.failures.slice(0, 5);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <BoardCard title={t`Slowest top 5`}>
        <RunTopList runs={slowest} emptyText={t`No finished runs in this range`} />
      </BoardCard>
      <BoardCard title={t`Failed top 5`}>
        <RunTopList
          runs={failures}
          emptyText={t`No failed runs in this range`}
          showError
        />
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
  const { t } = useLingui();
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
              {run.outcome === "completed" ? t`Completed` : t`Failed`}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">
                {run.title || t`Untitled run`}
              </span>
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
