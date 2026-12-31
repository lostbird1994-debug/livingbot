import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type {
  Bot,
  InsightsDetail,
  InsightsRunRow,
  InsightsSource,
  InsightsSummary,
} from "../../../../packages/workbench/src/contracts";
import {
  BoardCard,
  BoardNotes,
  EmptyState,
  LineChart,
  OUTCOME_META,
  Segmented,
  StackedBars,
  type StackedSeries,
  type StatItem,
  StatStrip,
  TabError,
  TooltipRow,
  TooltipTitle,
} from "../components/insights/board";
import {
  type BoardTheme,
  resolveBoardTheme,
  watchBoardTheme,
} from "../components/insights/board/theme";
import { AbilitiesTab } from "../components/insights/tabs/Abilities";
import { OverviewTab } from "../components/insights/tabs/Overview";
import {
  BOARD_TABS,
  type BoardTabKey,
  formatAxisDuration,
  friendlyError,
  insightsParams,
  isNotFoundError,
  MiniStats,
  summaryQueryKey,
  type TabContext,
} from "../components/insights/tabs/shared";
import { TasksTab } from "../components/insights/tabs/Tasks";
import { TokensTab } from "../components/insights/tabs/Tokens";
import { ToolsTab } from "../components/insights/tabs/Tools";
import {
  customRangeNotice,
  dayWindow,
  formatDateTime,
  formatDayInput,
  formatDelta,
  formatDuration,
  formatExact,
  formatInteger,
  formatPercent,
  formatSampleDuration,
  formatSampleSpeed,
  formatTokens,
  type InsightsRangeKey,
  outcomeLabel,
  outcomeTone,
  relativeTime,
  resolveInsightsRange,
  shortDay,
  sourceLabel,
} from "../lib/insights-format";
import { localConnected, localInsights } from "../lib/local-workbench";
import { readableError } from "../lib/readable-error";

const RANGE_OPTIONS: { key: InsightsRangeKey; label: string }[] = [
  { key: "today", label: "今日" },
  { key: "7d", label: "近 7 天" },
  { key: "30d", label: "近 30 天" },
  { key: "custom", label: "自定义" },
];

const SOURCE_OPTIONS: { key: InsightsSource; label: string }[] = [
  { key: "all", label: "全部来源" },
  { key: "chat", label: "普通对话" },
  { key: "routine", label: "定时任务" },
  { key: "delegation", label: "委派" },
];

const TAB_KEYS = BOARD_TABS.map((tab) => tab.key);

function runHref(run: InsightsRunRow): string {
  return `/app/${run.botId}?m=${encodeURIComponent(`engine:${run.runId}`)}`;
}

function isTabKey(value: string | null): value is BoardTabKey {
  return value !== null && (TAB_KEYS as string[]).includes(value);
}

export function InsightsPage({ bots: fallbackBots = [] }: { bots?: Pick<Bot, "id" | "name">[] }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const [theme, setTheme] = useState<BoardTheme>(() => resolveBoardTheme());

  useEffect(() => watchBoardTheme(setTheme), []);

  const rawRange = searchParams.get("range");
  const rangeKey: InsightsRangeKey =
    rawRange === "today" || rawRange === "30d" || rawRange === "custom" ? rawRange : "7d";
  const customFrom = searchParams.get("cfrom") ?? "";
  const customTo = searchParams.get("cto") ?? "";
  const { from, to } = resolveInsightsRange(rangeKey, customFrom, customTo, now);
  const botId = searchParams.get("botId") || null;
  const botDetail = searchParams.get("botDetail") || null;
  const routineId = searchParams.get("routineId") || null;
  const detailKind: "bot" | "routine" | null = routineId ? "routine" : botDetail ? "bot" : null;
  const rawSource = searchParams.get("source");
  const source: InsightsSource =
    rawSource === "chat" || rawSource === "routine" || rawSource === "delegation"
      ? rawSource
      : "all";
  const compare = searchParams.get("compare") !== "0";
  const rawDay = searchParams.get("day");
  const rawDayWindow = rawDay ? dayWindow(rawDay) : null;
  const day =
    rawDay && rawDayWindow && rawDayWindow.from >= from && rawDayWindow.to <= to ? rawDay : null;
  const rawTab = searchParams.get("tab");
  const activeTab: BoardTabKey = isTabKey(rawTab) ? rawTab : "overview";
  const toolQuery = searchParams.get("toolq");
  const ready = localConnected();

  const updateParams = useCallback(
    (patch: Record<string, string | null>, options?: { replace?: boolean }) => {
      setSearchParams((previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(patch)) {
          if (value === null || value === "") next.delete(key);
          else next.set(key, value);
        }
        return next;
      }, options);
    },
    [setSearchParams],
  );

  const summaryQuery = useQuery<InsightsSummary>({
    queryKey: summaryQueryKey(from, to, botId, source, day),
    queryFn: () =>
      localInsights<InsightsSummary>(
        `/api/insights/summary?${insightsParams(from, to, botId, source, { day })}`,
      ),
    enabled: ready && detailKind === null,
    retry: false,
  });

  const detailTargetId = routineId ?? botDetail;
  const detailQuery = useQuery<InsightsDetail>({
    queryKey: [
      "insights",
      "detail",
      detailKind ?? "none",
      detailTargetId ?? "",
      from,
      to,
      detailKind === "bot" ? source : "all",
    ],
    queryFn: () => {
      const params = new URLSearchParams({
        kind: detailKind === "routine" ? "routine" : "bot",
        id: detailTargetId ?? "",
        from: String(from),
        to: String(to),
      });
      if (detailKind === "bot" && source !== "all") params.set("source", source);
      return localInsights<InsightsDetail>(`/api/insights/detail?${params.toString()}`);
    },
    enabled: ready && detailKind !== null && Boolean(detailTargetId),
    retry: false,
  });

  function refresh() {
    setNow(Date.now());
    void queryClient.invalidateQueries({ queryKey: ["insights"] });
  }

  const isFetching = useIsFetching({ queryKey: ["insights"] }) > 0;

  function resetToOverview() {
    updateParams({ botDetail: null, routineId: null, day: null });
  }

  const openBot = useCallback(
    (targetId: string) => {
      updateParams({ botDetail: targetId, routineId: null, day: null });
    },
    [updateParams],
  );

  const openRoutine = useCallback(
    (targetId: string) => {
      updateParams({ routineId: targetId, botDetail: null, day: null });
    },
    [updateParams],
  );

  const openTab = useCallback(
    (tab: BoardTabKey) => {
      updateParams({ tab: tab === "overview" ? null : tab });
    },
    [updateParams],
  );

  function selectBot(value: string) {
    if (value === "all") updateParams({ botId: null, day: null });
    else updateParams({ botId: value, day: null });
  }

  function changeRange(next: InsightsRangeKey) {
    const patch: Record<string, string | null> = {
      range: next === "7d" ? null : next,
      day: null,
    };
    if (next === "custom" && (!customFrom || !customTo)) {
      const lastDay = new Date(to);
      lastDay.setDate(lastDay.getDate() - 1);
      patch.cfrom = customFrom || formatDayInput(from);
      patch.cto = customTo || formatDayInput(lastDay.getTime());
    }
    updateParams(patch);
  }

  function onTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const index = TAB_KEYS.indexOf(activeTab);
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % TAB_KEYS.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + TAB_KEYS.length) % TAB_KEYS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = TAB_KEYS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = TAB_KEYS[nextIndex]!;
    openTab(next);
    document.getElementById(`board-tab-${next}`)?.focus();
  }

  const detail = detailQuery.data;
  const summary = summaryQuery.data;
  const botOptions = summary?.options.bots ?? fallbackBots;
  const customNotice = rangeKey === "custom" ? customRangeNotice(customFrom, customTo) : null;
  const activeSelection =
    detailKind === "routine"
      ? (detail?.target.name ?? "例程")
      : detailKind === "bot"
        ? (detail?.target.name ?? "Bot 详情")
        : "";

  const ctx: TabContext = {
    from,
    to,
    botId,
    source,
    compare,
    day,
    now,
    toolQuery,
    updateParams,
    openBot,
    openRoutine,
    openTab,
  };

  return (
    <div data-board-theme={theme} className="flex min-h-0 flex-1 flex-col text-foreground">
      <div className="rk-scroll board-scroll flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1200px] px-4 pb-10 md:px-7">
          <header
            className="sticky top-0 z-30 -mx-4 mb-5 px-4 pt-3.5 pb-0 md:-mx-7 md:px-7"
            style={{
              background: "color-mix(in srgb, var(--background) 90%, transparent)",
              backdropFilter: "blur(10px)",
              borderBottom: "1px solid var(--border)",
            }}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {detailKind === null ? (
                <>
                  <h1 className="text-[15px] font-semibold tracking-tight">运行看板</h1>
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="board-live-dot" aria-hidden="true" />
                    更新于 {formatDateTime(now).slice(6)}
                  </span>
                </>
              ) : (
                <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1 text-sm">
                  <button
                    type="button"
                    onClick={resetToOverview}
                    className="board-focusable rounded-sm text-muted-foreground hover:text-foreground"
                  >
                    运行看板
                  </button>
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  {detailKind === "routine" ? (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          updateParams({
                            botDetail: detail?.target.botId ?? botId,
                            routineId: null,
                            day: null,
                          })
                        }
                        className="board-focusable max-w-[140px] truncate rounded-sm text-muted-foreground hover:text-foreground"
                      >
                        {detail?.target.botName ?? "Bot"}
                      </button>
                      <ChevronRight
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                      <span className="max-w-[180px] truncate font-medium" aria-current="page">
                        {activeSelection}
                      </span>
                    </>
                  ) : (
                    <span className="max-w-[220px] truncate font-medium" aria-current="page">
                      {activeSelection}
                    </span>
                  )}
                </nav>
              )}
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={refresh}
                  className="board-focusable inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs hover:bg-[var(--board-hover)]"
                  style={{ background: "var(--board-control-bg)" }}
                >
                  <RefreshCw
                    className={`size-3.5 ${isFetching ? "board-spin" : ""}`}
                    aria-hidden
                  />
                  刷新
                </button>
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Segmented
                label="时间范围"
                options={RANGE_OPTIONS}
                value={rangeKey}
                onChange={changeRange}
              />
              {rangeKey === "custom" ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <input
                    type="date"
                    aria-label="开始日期"
                    value={customFrom}
                    onChange={(event) => updateParams({ cfrom: event.target.value, day: null })}
                    className="board-input text-xs"
                  />
                  <span className="text-muted-foreground">至</span>
                  <input
                    type="date"
                    aria-label="结束日期"
                    value={customTo}
                    onChange={(event) => updateParams({ cto: event.target.value, day: null })}
                    className="board-input text-xs"
                  />
                </div>
              ) : null}
              <select
                aria-label="Bot"
                value={botId ?? "all"}
                onChange={(event) => selectBot(event.target.value)}
                className="board-select max-w-[160px] text-xs"
              >
                <option value="all">全部 Bot</option>
                {botOptions.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
                {botId && !botOptions.some((bot) => bot.id === botId) ? (
                  <option value={botId}>{detail?.target.name ?? botId}</option>
                ) : null}
              </select>
              {detailKind !== "routine" ? (
                <select
                  aria-label="来源"
                  value={source}
                  onChange={(event) =>
                    updateParams({
                      source: event.target.value === "all" ? null : event.target.value,
                      day: null,
                    })
                  }
                  className="board-select text-xs"
                >
                  {SOURCE_OPTIONS.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : null}
              <label className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={compare}
                  onChange={(event) => updateParams({ compare: event.target.checked ? null : "0" })}
                  className="size-3.5"
                  style={{ accentColor: "var(--board-series-1)" }}
                />
                对比上一周期
              </label>
              {day ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-[11px]">
                  聚焦 {day}
                  <button
                    type="button"
                    onClick={() => updateParams({ day: null })}
                    className="board-focusable rounded-sm underline underline-offset-2 hover:text-foreground"
                  >
                    清除
                  </button>
                </span>
              ) : null}
            </div>
            {customNotice ? (
              <p role="alert" className="mt-1.5 text-xs text-destructive">
                {customNotice}
              </p>
            ) : null}

            {detailKind === null ? (
              <div
                role="tablist"
                aria-label="看板标签页"
                onKeyDown={onTabKeyDown}
                className="board-scroll mt-3 flex gap-5 overflow-x-auto"
              >
                {BOARD_TABS.map((tab) => {
                  const active = activeTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      id={`board-tab-${tab.key}`}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-controls={`board-panel-${tab.key}`}
                      tabIndex={active ? 0 : -1}
                      onClick={() => openTab(tab.key)}
                      className={`board-focusable shrink-0 border-b-2 px-0.5 pb-2 text-xs whitespace-nowrap transition-colors ${
                        active
                          ? "border-[var(--board-series-1)] font-medium text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </header>

          {!ready ? (
            <BoardCard>
              <EmptyState title="运行看板需要连接本机服务后使用" compact />
            </BoardCard>
          ) : detailKind !== null ? (
            detailQuery.isPending ? (
              <DetailSkeleton />
            ) : detailQuery.isError ? (
              isNotFoundError(detailQuery.error) ? (
                <BoardCard>
                  <EmptyState
                    title={`找不到这个${detailKind === "routine" ? "例程" : " Bot"}，可能已被删除或链接已失效。`}
                    action={
                      <button
                        type="button"
                        onClick={resetToOverview}
                        className="board-focusable rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-[var(--board-hover)]"
                      >
                        返回运行看板
                      </button>
                    }
                  />
                </BoardCard>
              ) : (
                <TabError
                  message={friendlyError(detailQuery.error)}
                  onRetry={() => void detailQuery.refetch()}
                />
              )
            ) : detail ? (
              <DetailView detail={detail} detailKind={detailKind} ctx={ctx} />
            ) : null
          ) : (
            <div
              key={activeTab}
              role="tabpanel"
              id={`board-panel-${activeTab}`}
              aria-labelledby={`board-tab-${activeTab}`}
              className="board-tab-fade"
            >
              {activeTab === "overview" ? (
                <OverviewTab ctx={ctx} />
              ) : activeTab === "tasks" ? (
                <TasksTab ctx={ctx} />
              ) : activeTab === "tokens" ? (
                <TokensTab ctx={ctx} />
              ) : activeTab === "tools" ? (
                <ToolsTab ctx={ctx} />
              ) : (
                <AbilitiesTab ctx={ctx} />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="sr-only">正在加载详情…</span>
      <div className="h-[92px] animate-pulse board-card" />
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="h-64 animate-pulse board-card" />
        <div className="h-64 animate-pulse board-card" />
      </div>
      <div className="h-48 animate-pulse board-card" />
    </div>
  );
}

function DetailView({
  detail,
  detailKind,
  ctx,
}: {
  detail: InsightsDetail;
  detailKind: "bot" | "routine";
  ctx: TabContext;
}) {
  const metrics = detail.metrics;
  const previous = detail.previous;
  const delta = (
    current: number | null | undefined,
    prev: number | null | undefined,
    options: { unit?: "value" | "ratio"; higherIsBetter?: boolean | null } = {},
  ) => (ctx.compare ? formatDelta(current, prev, options) : null);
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
      valueTitle: `${formatExact(metrics.runs)} 次`,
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
      value: formatInteger(metrics.toolCalls),
      sub: `失败 ${formatInteger(metrics.toolFailed)}`,
    },
    {
      key: "runSpeed",
      label: "轮次吞吐 P50",
      value: formatSampleSpeed(detail.runSpeed.n, detail.runSpeed.p50),
      sub: `已完成运行 ${formatInteger(detail.runSpeed.n)} 次`,
    },
  ];

  const buckets = detail.series.map((point) => ({ key: point.day, label: shortDay(point.day) }));
  const stackValues: Record<string, Record<string, number>> = {};
  for (const point of detail.series) {
    stackValues[point.day] = {
      completed: point.completed,
      failed: point.failed,
      cancelled: point.cancelled,
      interrupted: point.interrupted,
      active: point.active,
    };
  }
  const stackSeries: StackedSeries[] = OUTCOME_META.map((meta) => ({
    key: meta.key,
    label: meta.label,
    color: meta.color,
  }));
  const previousTotals =
    ctx.compare && detail.previousSeries.length === detail.series.length
      ? detail.previousSeries.map((point) => point.runs)
      : null;

  const trendLabels = detail.series.map((point) => shortDay(point.day));
  const durationSeries = [
    {
      key: "p50",
      label: "典型耗时 P50",
      color: "var(--board-series-1)",
      values: detail.series.map((point) => point.durationP50Ms),
    },
    {
      key: "p90",
      label: "偏慢耗时 P90",
      color: "var(--board-series-2)",
      values: detail.series.map((point) => point.durationP90Ms),
    },
    ...(ctx.compare && detail.previousSeries.length === detail.series.length
      ? [
          {
            key: "prev",
            label: "上期 P50",
            color: "var(--board-axis-text)",
            values: detail.previousSeries.map((point) => point.durationP50Ms),
            dashed: true,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <StatStrip items={items} />

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <BoardCard
          title="每日运行趋势"
          subtitle={ctx.compare && previousTotals ? "虚线为上一周期同日运行数" : "按结果堆叠"}
        >
          <StackedBars
            buckets={buckets}
            series={stackSeries}
            values={stackValues}
            previousTotals={previousTotals}
            formatValue={(value) => `${formatInteger(value)} 次`}
            formatAxis={(value) => formatInteger(value)}
            ariaLabel="详情每日运行趋势"
            emptyText="所选区间没有运行"
            tooltip={(bucket) => {
              const point = detail.series.find((entry) => entry.day === bucket.key);
              if (!point) return bucket.label;
              return (
                <>
                  <TooltipTitle>{point.day}</TooltipTitle>
                  <TooltipRow label="完成" value={formatInteger(point.completed)} />
                  <TooltipRow label="失败" value={formatInteger(point.failed)} />
                  <TooltipRow label="已取消" value={formatInteger(point.cancelled)} />
                  <TooltipRow label="中断" value={formatInteger(point.interrupted)} />
                  <TooltipRow label="合计" value={`${formatInteger(point.runs)} 次`} />
                </>
              );
            }}
          />
        </BoardCard>
        <BoardCard title="耗时趋势" subtitle="典型 P50 与偏慢 P90；虚线为上期 P50">
          <LineChart
            labels={trendLabels}
            series={durationSeries}
            ariaLabel="详情耗时趋势"
            formatValue={(value) => formatDuration(value)}
            formatAxis={(value) => formatAxisDuration(value)}
            emptyText="所选区间没有耗时数据"
            tooltip={(index) => {
              const point = detail.series[index];
              if (!point) return trendLabels[index] ?? "";
              return (
                <>
                  <TooltipTitle>{point.day}</TooltipTitle>
                  <TooltipRow
                    label="典型 P50"
                    swatch="var(--board-series-1)"
                    value={formatDuration(point.durationP50Ms)}
                  />
                  <TooltipRow
                    label="偏慢 P90"
                    swatch="var(--board-series-2)"
                    value={formatDuration(point.durationP90Ms)}
                  />
                  <TooltipRow label="运行" value={`${formatInteger(point.runs)} 次`} />
                </>
              );
            }}
          />
        </BoardCard>
      </div>

      {detailKind === "bot" ? (
        <>
          <BoardCard
            title="定时任务"
            subtitle={detail.routines.length > 0 ? "点击任一行进入例程详情" : undefined}
          >
            {detail.routines.length === 0 ? (
              <EmptyState title="该 Bot 在所选区间没有定时任务运行" compact />
            ) : (
              <ul className="divide-y divide-border/60">
                {detail.routines.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      onClick={() => ctx.openRoutine(row.id)}
                      className="board-focusable flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{row.name}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          运行 {formatInteger(row.metrics.runs)} 次 · 成功率{" "}
                          {formatPercent(row.metrics.successRate)} · P50{" "}
                          {formatSampleDuration(
                            row.metrics.durationSamples,
                            row.metrics.durationP50Ms,
                          )}{" "}
                          · 失败 {formatInteger(row.metrics.failed)}
                        </span>
                      </span>
                      <ChevronRight
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </BoardCard>
          <BoardCard title="普通对话汇总" subtitle="该 Bot 在本期的非定时运行">
            {detail.chat ? (
              <MiniStats
                items={[
                  {
                    key: "runs",
                    label: "运行次数",
                    value: formatInteger(detail.chat.metrics.runs),
                    sub: `完成 ${formatInteger(detail.chat.metrics.completed)} · 失败 ${formatInteger(
                      detail.chat.metrics.failed,
                    )}`,
                  },
                  {
                    key: "success",
                    label: "成功率",
                    value: formatPercent(detail.chat.metrics.successRate),
                  },
                  {
                    key: "firstResponse",
                    label: "首响 P50",
                    value: formatSampleDuration(
                      detail.chat.metrics.firstResponseSamples,
                      detail.chat.metrics.firstResponseP50Ms,
                    ),
                  },
                  {
                    key: "p50",
                    label: "典型耗时 P50",
                    value: formatSampleDuration(
                      detail.chat.metrics.durationSamples,
                      detail.chat.metrics.durationP50Ms,
                    ),
                  },
                  {
                    key: "tokens",
                    label: "Token 总量",
                    value: formatTokens(detail.chat.metrics.tokens.total),
                    sub: `模型调用 ${formatInteger(detail.chat.metrics.tokens.calls)} 次`,
                  },
                  {
                    key: "tools",
                    label: "工具调用",
                    value: formatInteger(detail.chat.metrics.toolCalls),
                  },
                ]}
              />
            ) : (
              <EmptyState title="所选区间没有普通对话或委派运行" compact />
            )}
          </BoardCard>
        </>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <BoardCard title="最慢 Top5" subtitle="点击打开对应会话并定位到该次运行">
          <DetailRunList
            runs={detail.aux.slowest.slice(0, 5)}
            emptyText="所选区间没有已结束的运行"
          />
        </BoardCard>
        <BoardCard title="失败 Top5" subtitle="点击打开对应会话并定位到该次运行">
          <DetailRunList
            runs={detail.aux.failures.slice(0, 5)}
            emptyText="所选区间没有失败的运行"
            showError
          />
        </BoardCard>
      </div>

      <BoardCard
        title={detailKind === "routine" ? "运行列表" : "该 Bot 的运行"}
        subtitle={`显示最近 ${formatInteger(detail.runs.length)} 条`}
      >
        <DetailRunList runs={detail.runs.slice(0, 20)} emptyText="所选区间没有运行记录" showError />
        {detail.runs.length > 20 ? (
          <p className="mt-2 text-[11px] text-muted-foreground">
            仅显示最近 20 条；可缩小时间范围或切换来源筛选。
          </p>
        ) : null}
      </BoardCard>

      <BoardNotes notes={detail.aux.notes} />
    </div>
  );
}

function DetailRunList({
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
            <span className={`mt-0.5 w-12 shrink-0 text-[11px] ${outcomeTone(run.outcome)}`}>
              {outcomeLabel(run.outcome)}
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
              <span>{formatDuration(run.durationMs)}</span>
              <ChevronRight className="size-3.5" aria-hidden />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
