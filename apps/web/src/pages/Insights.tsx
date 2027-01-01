import { useLingui } from "@lingui/react/macro";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type {
  Bot,
  InsightsDetail,
  InsightsRunRow,
  InsightsSource,
  InsightsSummary,
} from "../../../../packages/workbench/src/contracts";
import { BotPicker } from "../components/insights/BotPicker";
import {
  BoardCard,
  BoardNotes,
  EmptyAction,
  EmptyState,
  LineChart,
  outcomeMeta,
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
  BOARD_REFRESH_MS,
  type BoardTabKey,
  boardTabs,
  errorDetail,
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
  customDraftNotice,
  customRangeNotice,
  dayWindow,
  formatClock,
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
  trendWindowStart,
} from "../lib/insights-format";
import {
  forgetConnection,
  localConnected,
  localConnection,
  localInsights,
} from "../lib/local-workbench";
import { readableError } from "../lib/readable-error";

const TAB_KEYS: BoardTabKey[] = ["overview", "tasks", "tokens", "tools", "abilities"];

function runHref(run: InsightsRunRow): string {
  return `/app/${run.botId}?m=${encodeURIComponent(`engine:${run.runId}`)}`;
}

function isTabKey(value: string | null): value is BoardTabKey {
  return value !== null && (TAB_KEYS as string[]).includes(value);
}

export function InsightsPage({ bots: fallbackBots = [] }: { bots?: Pick<Bot, "id" | "name">[] }) {
  const { t } = useLingui();
  const rangeOptions: { key: InsightsRangeKey; label: string }[] = [
    { key: "today", label: t`Today` },
    { key: "yesterday", label: t`Yesterday` },
    { key: "3d", label: t`Last 3 days` },
    { key: "7d", label: t`Last 7 days` },
    { key: "30d", label: t`Last 30 days` },
  ];
  const sourceOptions: { key: InsightsSource; label: string }[] = [
    { key: "all", label: t`All sources` },
    { key: "chat", label: t`Chat` },
    { key: "routine", label: t`Scheduled tasks` },
    { key: "delegation", label: t`Delegation` },
  ];
  const tabs = boardTabs();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const [theme, setTheme] = useState<BoardTheme>(() => resolveBoardTheme());
  const [refreshing, setRefreshing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [justUpdated, setJustUpdated] = useState(false);
  const flashTimer = useRef<number | null>(null);
  // Tabs play their entrance motion once per browser session; switching back
  // to a tab already seen renders instantly instead of replaying the stagger.
  const seenTabs = useRef<Set<string>>(new Set());
  const [animateTab, setAnimateTab] = useState(true);

  useEffect(() => watchBoardTheme(setTheme), []);
  useEffect(
    () => () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    [],
  );

  const rawRange = searchParams.get("range");
  const rangeKey: InsightsRangeKey =
    rawRange === "today" ||
    rawRange === "yesterday" ||
    rawRange === "3d" ||
    rawRange === "30d" ||
    rawRange === "custom"
      ? rawRange
      : "7d";
  const customFrom = searchParams.get("cfrom") ?? "";
  const customTo = searchParams.get("cto") ?? "";
  const { from, to } = resolveInsightsRange(rangeKey, customFrom, customTo, now);
  const trendFrom = trendWindowStart(from, to);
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

  // Draft state for the custom-range picker: nothing is queried until "应用".
  const [customDraft, setCustomDraft] = useState({ from: customFrom, to: customTo });
  useEffect(() => {
    if (rangeKey !== "custom") return;
    setCustomDraft({
      from: customFrom || formatDayInput(from),
      to: customTo || formatDayInput(to - 1),
    });
    // Only resync when the applied range changes, never while the user types.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey, customFrom, customTo]);

  useEffect(() => {
    if (seenTabs.current.has(activeTab)) {
      setAnimateTab(false);
      return;
    }
    seenTabs.current.add(activeTab);
    setAnimateTab(true);
  }, [activeTab]);

  const updateParams = useCallback(
    (patch: Record<string, string | null>, options?: { replace?: boolean }) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === "") next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: options?.replace ?? true },
      );
    },
    [setSearchParams],
  );

  const summaryQuery = useQuery<InsightsSummary>({
    queryKey: summaryQueryKey(from, to, botId, source, day, trendFrom),
    queryFn: () =>
      localInsights<InsightsSummary>(
        `/api/insights/summary?${insightsParams(from, to, botId, source, {
          day,
          trendFrom: trendFrom === null ? null : String(trendFrom),
        })}`,
      ),
    enabled: ready && detailKind === null,
    retry: false,
    refetchInterval: BOARD_REFRESH_MS,
    refetchIntervalInBackground: false,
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
    refetchInterval: BOARD_REFRESH_MS,
    refetchIntervalInBackground: false,
  });

  // Every successful fetch (manual or the 30s poll) refreshes the clock and the
  // relative times so "今日" rolls over at midnight without a reload.
  const dataStamp = detailKind === null ? summaryQuery.dataUpdatedAt : detailQuery.dataUpdatedAt;
  useEffect(() => {
    if (dataStamp > 0) setNow(Date.now());
  }, [dataStamp]);

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    setJustUpdated(false);
    const started = Date.now();
    try {
      await queryClient.invalidateQueries({ queryKey: ["insights"] });
    } finally {
      // Keep the spinner visible for a beat so fast local responses still confirm.
      const remaining = 220 - (Date.now() - started);
      if (remaining > 0) await new Promise((resolve) => window.setTimeout(resolve, remaining));
      setNow(Date.now());
      setRefreshing(false);
      setJustUpdated(true);
      flashTimer.current = window.setTimeout(() => setJustUpdated(false), 1600);
    }
  }

  const isFetching = useIsFetching({ queryKey: ["insights"] }) > 0;

  async function retryConnection() {
    if (connecting) return;
    setConnecting(true);
    try {
      // The first attempt is cached even when it found nothing, so drop it
      // before asking the desktop bridge again; a state change re-renders.
      forgetConnection();
      await localConnection();
    } finally {
      setConnecting(false);
    }
  }

  function resetToOverview() {
    updateParams({ botDetail: null, routineId: null, day: null });
  }

  const openBot = useCallback(
    (targetId: string) => {
      // Entering a detail is real navigation, so it pushes history; the Back
      // button returns to the filtered board, not to a previous filter edit.
      updateParams({ botDetail: targetId, routineId: null, day: null }, { replace: false });
    },
    [updateParams],
  );

  const openRoutine = useCallback(
    (targetId: string) => {
      updateParams({ routineId: targetId, botDetail: null, day: null }, { replace: false });
    },
    [updateParams],
  );

  const openTab = useCallback(
    (tab: BoardTabKey) => {
      updateParams({ tab: tab === "overview" ? null : tab });
    },
    [updateParams],
  );

  function selectBot(value: string | null) {
    if (!value) updateParams({ botId: null, day: null });
    else updateParams({ botId: value, day: null });
  }

  function changeRange(next: InsightsRangeKey) {
    if (next === rangeKey && next !== "custom") return;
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

  function applyCustomRange() {
    if (customDraftNotice(customDraft.from, customDraft.to) !== null) return;
    updateParams({
      range: "custom",
      cfrom: customDraft.from,
      cto: customDraft.to,
      day: null,
    });
  }

  function resetFilters() {
    updateParams({
      botId: null,
      source: null,
      day: null,
      toolq: null,
      compare: null,
      range: null,
      cfrom: null,
      cto: null,
    });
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
  const draftNotice =
    rangeKey === "custom" ? customDraftNotice(customDraft.from, customDraft.to) : null;
  const hasFilters =
    Boolean(botId) ||
    source !== "all" ||
    Boolean(day) ||
    rangeKey !== "7d" ||
    !compare ||
    Boolean(toolQuery);
  const span = to - from;
  const compareLabel = t`vs previous period: ${formatDayInput(from - span)} to ${formatDayInput(from - 1)}`;
  const activeSelection =
    detailKind === "routine"
      ? (detail?.target.name ?? t`Scheduled tasks`)
      : detailKind === "bot"
        ? (detail?.target.name ?? t`Bot details`)
        : "";

  const animateTabNow = animateTab;
  const ctx: TabContext = {
    from,
    to,
    trendFrom,
    botId,
    source,
    compare,
    compareLabel,
    day,
    now,
    toolQuery,
    updateParams,
    setRange: changeRange,
    resetFilters,
    openBot,
    openRoutine,
    openTab,
  };

  return (
    <div data-board-theme={theme} className="flex min-h-0 flex-1 flex-col text-foreground">
      <div className="rk-scroll board-scroll flex-1 overflow-y-auto">
        <header
          className="sticky top-0 z-30 mb-5 pt-3.5 pb-0"
          style={{
            background: "color-mix(in srgb, var(--background) 90%, transparent)",
            backdropFilter: "blur(10px)",
            borderBottom: "1px solid var(--border)",
          }}
        >
          <div className="mx-auto w-full max-w-[1680px] px-4 md:px-8 xl:px-10">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {detailKind === null ? (
                <>
                  <h1 className="text-[15px] font-semibold tracking-tight">{t`Run board`}</h1>
                  <span
                    className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
                    title={t`Refreshes automatically every 30 seconds; you can also click Refresh on the right`}
                  >
                    <span className="board-live-dot" aria-hidden="true" />
                    <span role="status" aria-live="polite">
                      {refreshing || isFetching
                        ? t`Updating…`
                        : t`Live · updated at ${formatClock(now)}`}
                    </span>
                  </span>
                  {justUpdated && !refreshing && !isFetching ? (
                    <span className="board-updated text-[11px] font-medium" role="status">
                      {t`Updated`}
                    </span>
                  ) : null}
                </>
              ) : (
                <nav aria-label={t`Breadcrumb`} className="flex min-w-0 items-center gap-1 text-sm">
                  <button
                    type="button"
                    onClick={resetToOverview}
                    className="board-focusable rounded-sm text-muted-foreground hover:text-foreground"
                  >
                    {t`Run board`}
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
                  disabled={refreshing}
                  aria-busy={refreshing}
                  className="board-focusable inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs hover:bg-[var(--board-hover)] disabled:opacity-70"
                  style={{ background: "var(--board-control-bg)" }}
                >
                  <RefreshCw
                    className={`size-3.5 ${isFetching || refreshing ? "board-spin" : ""}`}
                    aria-hidden
                  />
                  {refreshing ? t`Refreshing…` : t`Refresh`}
                </button>
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Segmented
                label={t`Time range`}
                options={rangeOptions}
                value={rangeKey}
                onChange={changeRange}
              />
              <button
                type="button"
                aria-pressed={rangeKey === "custom"}
                onClick={() => changeRange(rangeKey === "custom" ? "7d" : "custom")}
                className={`board-focusable rounded-[7px] px-2.5 py-[5px] text-[11px] leading-4 whitespace-nowrap transition-colors ${
                  rangeKey === "custom"
                    ? "font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                style={
                  rangeKey === "custom"
                    ? {
                        background: "var(--board-segment-active-bg)",
                        boxShadow: "var(--board-segment-active-shadow)",
                        border: "1px solid var(--border)",
                      }
                    : { border: "1px solid var(--border)" }
                }
              >
                {t`Custom`}
              </button>
              {rangeKey === "custom" ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <input
                    type="date"
                    aria-label={t`Start date`}
                    aria-invalid={draftNotice !== null}
                    value={customDraft.from}
                    onChange={(event) =>
                      setCustomDraft((draft) => ({ ...draft, from: event.target.value }))
                    }
                    className="board-input text-xs"
                  />
                  <span className="text-muted-foreground">{t`to`}</span>
                  <input
                    type="date"
                    aria-label={t`End date`}
                    aria-invalid={draftNotice !== null}
                    value={customDraft.to}
                    onChange={(event) =>
                      setCustomDraft((draft) => ({ ...draft, to: event.target.value }))
                    }
                    className="board-input text-xs"
                  />
                  <button
                    type="button"
                    onClick={applyCustomRange}
                    disabled={draftNotice !== null}
                    className="board-focusable h-[30px] rounded-lg border border-border px-3 text-xs hover:bg-[var(--board-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {t`Apply`}
                  </button>
                  {draftNotice ? (
                    <span role="alert" className="text-[11px] text-destructive">
                      {draftNotice}
                    </span>
                  ) : null}
                </div>
              ) : null}
              <BotPicker
                value={botId}
                bots={botOptions}
                extra={botId ? { id: botId, name: detail?.target.name ?? botId } : null}
                onChange={selectBot}
              />
              {detailKind !== "routine" ? (
                <select
                  aria-label={t`Source`}
                  value={source}
                  onChange={(event) =>
                    updateParams({
                      source: event.target.value === "all" ? null : event.target.value,
                      day: null,
                    })
                  }
                  className="board-select text-xs"
                >
                  {sourceOptions.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : null}
              <button
                type="button"
                aria-pressed={compare}
                onClick={() => updateParams({ compare: compare ? "0" : null })}
                title={t`Overlay the previous period of equal length on metrics and charts for comparison`}
                className={`board-focusable inline-flex min-h-7 items-center rounded-lg border px-2.5 py-1 text-[11px] leading-4 whitespace-nowrap transition-colors ${
                  compare
                    ? "font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                style={
                  compare
                    ? {
                        background: "var(--board-active-bg)",
                        borderColor: "var(--board-focus-ring)",
                      }
                    : { borderColor: "var(--border)" }
                }
              >
                {t`Compare with previous period`}
              </button>
              {day ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-1 text-[11px] leading-4">
                  {t`Focused ${day}`}
                  <button
                    type="button"
                    onClick={() => updateParams({ day: null })}
                    className="board-focusable rounded-sm px-1 underline underline-offset-2 hover:text-foreground"
                  >
                    {t`Clear`}
                  </button>
                </span>
              ) : null}
              {detailKind === null && hasFilters ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="board-focusable inline-flex min-h-7 items-center rounded-lg px-2.5 py-1 text-[11px] leading-4 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  {t`Reset filters`}
                </button>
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
                aria-label={t`Board tabs`}
                onKeyDown={onTabKeyDown}
                className="board-scroll mt-3 flex gap-5 overflow-x-auto"
              >
                {tabs.map((tab) => {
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
          </div>
        </header>

        <div className="mx-auto w-full max-w-[1680px] px-4 pb-10 md:px-8 xl:px-10">
          {!ready ? (
            <BoardCard>
              <EmptyState
                title={t`The run board needs a connection to the local service`}
                hint={t`Make sure LivingBot is running; if it just started, click Retry connection.`}
                compact
                action={
                  <EmptyAction onClick={() => void retryConnection()}>
                    {connecting ? t`Connecting…` : t`Retry connection`}
                  </EmptyAction>
                }
              />
            </BoardCard>
          ) : detailKind !== null ? (
            detailQuery.isPending ? (
              <DetailSkeleton />
            ) : detailQuery.isError ? (
              isNotFoundError(detailQuery.error) ? (
                <BoardCard>
                  <EmptyState
                    title={
                      detailKind === "routine"
                        ? t`Couldn't find this scheduled task — it may have been deleted or the link is no longer valid.`
                        : t`Couldn't find this bot — it may have been deleted or the link is no longer valid.`
                    }
                    action={
                      <button
                        type="button"
                        onClick={resetToOverview}
                        className="board-focusable rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-[var(--board-hover)]"
                      >
                        {t`Back to run board`}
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
              data-board-motion={animateTabNow ? "on" : "off"}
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
  const { t } = useLingui();
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="sr-only">{t`Loading details…`}</span>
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
  const { t } = useLingui();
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
      label: t`Runs`,
      value: formatInteger(metrics.runs),
      valueTitle: t`${formatExact(metrics.runs)} runs`,
      sub: t`${formatInteger(metrics.completed)} completed · ${formatInteger(metrics.failed)} failed`,
      delta: delta(metrics.runs, previous.runs),
    },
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
      label: t`Slow tail P90`,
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
      key: "firstResponse",
      label: t`First response P50`,
      value: formatSampleDuration(metrics.firstResponseSamples, metrics.firstResponseP50Ms),
      sub: t`${formatInteger(metrics.firstResponseSamples)} samples`,
      delta: sampleDelta(
        metrics.firstResponseSamples,
        previous.firstResponseSamples,
        metrics.firstResponseP50Ms,
        previous.firstResponseP50Ms,
      ),
    },
    {
      key: "tokens",
      label: t`Total tokens`,
      value: formatTokens(metrics.tokens.total),
      valueTitle: t`${formatExact(metrics.tokens.total)} tokens`,
      sub: t`${formatInteger(metrics.tokens.calls)} model calls`,
      delta: delta(metrics.tokens.total, previous.tokens.total),
    },
    {
      key: "tools",
      label: t`Tool calls`,
      value: formatInteger(metrics.toolCalls),
      sub: t`${formatInteger(metrics.toolFailed)} failed`,
    },
    {
      key: "outputSpeed",
      label: t`Output speed`,
      value: formatSampleSpeed(detail.outputSpeed.n, detail.outputSpeed.speed),
      sub: t`${formatInteger(detail.outputSpeed.n)} model calls · Turn throughput ${formatSampleSpeed(detail.runSpeed.n, detail.runSpeed.p50)}`,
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
  const stackSeries: StackedSeries[] = outcomeMeta().map((meta) => ({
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
      label: t`Typical duration P50`,
      color: "var(--board-series-1)",
      values: detail.series.map((point) => point.durationP50Ms),
    },
    {
      key: "p90",
      label: t`Slow tail P90`,
      color: "var(--board-series-2)",
      values: detail.series.map((point) => point.durationP90Ms),
    },
    ...(ctx.compare && detail.previousSeries.length === detail.series.length
      ? [
          {
            key: "prev",
            label: t`Previous P50`,
            color: "var(--board-axis-text)",
            values: detail.previousSeries.map((point) => point.durationP50Ms),
            dashed: true,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <StatStrip items={items} deltaTitle={ctx.compareLabel} />

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <BoardCard
          title={t`Daily runs`}
          subtitle={
            ctx.compare && previousTotals
              ? t`Dashed line is the same-day run count last period`
              : t`Stacked by outcome`
          }
        >
          <StackedBars
            buckets={buckets}
            series={stackSeries}
            values={stackValues}
            previousTotals={previousTotals}
            formatValue={(value) => t`${formatInteger(value)} runs`}
            formatAxis={(value) => formatInteger(value)}
            ariaLabel={t`Daily runs for this detail`}
            emptyText={t`No runs in this range`}
            tooltip={(bucket) => {
              const point = detail.series.find((entry) => entry.day === bucket.key);
              if (!point) return bucket.label;
              return (
                <>
                  <TooltipTitle>{point.day}</TooltipTitle>
                  <TooltipRow label={t`Completed`} value={formatInteger(point.completed)} />
                  <TooltipRow label={t`Failed`} value={formatInteger(point.failed)} />
                  <TooltipRow label={t`Cancelled`} value={formatInteger(point.cancelled)} />
                  <TooltipRow label={t`Interrupted`} value={formatInteger(point.interrupted)} />
                  <TooltipRow label={t`Total`} value={t`${formatInteger(point.runs)} runs`} />
                </>
              );
            }}
          />
        </BoardCard>
        <BoardCard
          title={t`Duration trend`}
          subtitle={t`Typical P50 and slow tail P90; dashed line is the previous P50`}
        >
          <LineChart
            labels={trendLabels}
            series={durationSeries}
            ariaLabel={t`Duration trend for this detail`}
            formatValue={(value) => formatDuration(value)}
            formatAxis={(value) => formatAxisDuration(value)}
            emptyText={t`No duration data in this range`}
            tooltip={(index) => {
              const point = detail.series[index];
              if (!point) return trendLabels[index] ?? "";
              return (
                <>
                  <TooltipTitle>{point.day}</TooltipTitle>
                  <TooltipRow
                    label={t`Typical P50`}
                    swatch="var(--board-series-1)"
                    value={formatDuration(point.durationP50Ms)}
                  />
                  <TooltipRow
                    label={t`Slow P90`}
                    swatch="var(--board-series-2)"
                    value={formatDuration(point.durationP90Ms)}
                  />
                  <TooltipRow label={t`Runs`} value={t`${formatInteger(point.runs)} runs`} />
                </>
              );
            }}
          />
        </BoardCard>
      </div>

      {detailKind === "bot" ? (
        <>
          <BoardCard title={t`Scheduled tasks`}>
            {detail.routines.length === 0 ? (
              <EmptyState title={t`This bot had no scheduled task runs in this range`} compact />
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
                          {t`${formatInteger(row.metrics.runs)} runs · Success rate ${formatPercent(
                            row.metrics.successRate,
                          )} · P50 ${formatSampleDuration(
                            row.metrics.durationSamples,
                            row.metrics.durationP50Ms,
                          )} · Failed ${formatInteger(row.metrics.failed)}`}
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
          <BoardCard
            title={t`Chat summary`}
            subtitle={t`This bot's non-scheduled runs in this period`}
          >
            {detail.chat ? (
              <MiniStats
                items={[
                  {
                    key: "runs",
                    label: t`Runs`,
                    value: formatInteger(detail.chat.metrics.runs),
                    sub: t`${formatInteger(detail.chat.metrics.completed)} completed · ${formatInteger(
                      detail.chat.metrics.failed,
                    )} failed`,
                  },
                  {
                    key: "success",
                    label: t`Success rate`,
                    value: formatPercent(detail.chat.metrics.successRate),
                  },
                  {
                    key: "firstResponse",
                    label: t`First response P50`,
                    value: formatSampleDuration(
                      detail.chat.metrics.firstResponseSamples,
                      detail.chat.metrics.firstResponseP50Ms,
                    ),
                  },
                  {
                    key: "p50",
                    label: t`Typical duration P50`,
                    value: formatSampleDuration(
                      detail.chat.metrics.durationSamples,
                      detail.chat.metrics.durationP50Ms,
                    ),
                  },
                  {
                    key: "tokens",
                    label: t`Total tokens`,
                    value: formatTokens(detail.chat.metrics.tokens.total),
                    sub: t`${formatInteger(detail.chat.metrics.tokens.calls)} model calls`,
                  },
                  {
                    key: "tools",
                    label: t`Tool calls`,
                    value: formatInteger(detail.chat.metrics.toolCalls),
                  },
                ]}
              />
            ) : (
              <EmptyState title={t`No chat or delegation runs in this range`} compact />
            )}
          </BoardCard>
        </>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <BoardCard title={t`Slowest top 5`}>
          <DetailRunList
            runs={detail.aux.slowest.slice(0, 5)}
            emptyText={t`No finished runs in this range`}
          />
        </BoardCard>
        <BoardCard title={t`Failed top 5`}>
          <DetailRunList
            runs={detail.aux.failures.slice(0, 5)}
            emptyText={t`No failed runs in this range`}
            showError
          />
        </BoardCard>
      </div>

      <BoardCard
        title={detailKind === "routine" ? t`Run list` : t`Runs for this bot`}
        subtitle={t`Showing the latest ${formatInteger(detail.runs.length)}`}
      >
        <DetailRunList
          runs={detail.runs.slice(0, 20)}
          emptyText={t`No runs in this range`}
          showError
        />
        {detail.runs.length > 20 ? (
          <p className="mt-2 text-[11px] text-muted-foreground">
            {t`Showing the latest 20 only; narrow the time range or change the source filter.`}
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
            <span className={`mt-0.5 w-12 shrink-0 text-[11px] ${outcomeTone(run.outcome)}`}>
              {outcomeLabel(run.outcome)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{run.title || t`Untitled run`}</span>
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
