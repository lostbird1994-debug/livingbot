import type {
  Bot,
  RoutineOverviewEntry,
  RunActivityRow,
} from "@livingbot/contracts";
import { isRetryableError, normalizeRunError } from "@livingbot/core";
import { Switch } from "@livingbot/ui-web";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  PeerStatusBadge,
  PeerThreadDialog,
  peerTypeLabel,
  usePeerLetters,
} from "../../components/peer-letters";
import { cronLabels } from "../../lib/cron";
import { localTaskBoard } from "../../lib/local-tasks";
import { localConnected, useLocalJournalRefresh } from "../../lib/local-workbench";
import { useSpaceQueries } from "../../lib/query";
import { formatRelativeTime } from "../../lib/relative-time";
import { translateRunError } from "../../lib/run-error";
import type { RunBucket } from "../../lib/task-board";
import {
  formatClock,
  formatElapsed,
  formatMoment,
  formatTokens,
  groupRoutinesByNextRun,
  groupRunsByDay,
  isActiveRun,
  outcomeDuration,
  runBoardStatus,
  runElapsedMs,
  runEndClock,
  runTimeHint,
  scheduleText,
} from "../../lib/task-board";
import { errorText } from "../../lib/user-error";

const ROUTINES_KEY = ["local-task-routines"] as const;

const FILTERS: { key: "all" | RunBucket; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "running", label: "运行中" },
  { key: "waiting", label: "等待你处理" },
  { key: "failed", label: "失败" },
  { key: "done", label: "完成" },
];

/** The "任务" workspace view: run records and the routines schedule, one tab each. */
export function TaskBoard({ bots }: { bots: Bot[] }) {
  const [tab, setTab] = useState<"runs" | "routines">("runs");
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  // Polls while open in the cloud build; a refused request (signed out, forbidden) stops polling.
  const poll = {
    refetchInterval: (query: { state: { error: unknown } }) =>
      localConnected() || (query.state.error && !isRetryableError(query.state.error))
        ? false
        : 15_000,
  } as const;
  const active = useQuery(queries.runs.list.queryOptions({ input: { filter: "active" }, ...poll }));
  const recent = useQuery(queries.runs.list.queryOptions({ input: { filter: "recent" }, ...poll }));
  const routines = useQuery({
    queryKey: ROUTINES_KEY,
    queryFn: async () => (await localTaskBoard()).overview(),
    enabled: localConnected(),
    retry: false,
  });

  const refreshRuns = async () => {
    await Promise.all([active.refetch(), recent.refetch()]);
  };
  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ROUTINES_KEY }),
      queryClient.invalidateQueries({ queryKey: queries.runs.list.key() }),
    ]);
  };
  useLocalJournalRefresh(["tasks.changed", "routines.changed"], async () => {
    await refreshAll();
  });

  const runs = useMemo(() => {
    const byId = new Map<string, RunActivityRow>();
    for (const run of active.data?.runs ?? []) byId.set(run.runId, run);
    for (const run of recent.data?.runs ?? []) if (!byId.has(run.runId)) byId.set(run.runId, run);
    return [...byId.values()];
  }, [active.data, recent.data]);

  const spaceBotIds = useMemo(() => new Set(bots.map((bot) => bot.id)), [bots]);
  const routineRows = useMemo(
    () => (routines.data?.routines ?? []).filter((entry) => spaceBotIds.has(entry.botId)),
    [routines.data, spaceBotIds],
  );
  const routinesFailed = routineRows.some((entry) => entry.last?.outcome === "failed");
  const runsReady = active.data !== undefined || recent.data !== undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center border-b border-border px-5 md:px-7">
        <h1 className="text-[15px] font-medium">任务</h1>
      </header>
      <div className="rk-scroll flex-1 overflow-y-auto px-5 pb-14 pt-4 md:px-7">
        <div className="mx-auto w-full max-w-[980px]">
          <div
            className="mb-3.5 flex gap-6 border-b border-border"
            role="tablist"
            aria-label="任务视图"
          >
            <button
              type="button"
              role="tab"
              id="task-tab-runs"
              aria-selected={tab === "runs"}
              aria-controls="task-panel-runs"
              onClick={() => setTab("runs")}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent py-2 text-sm text-muted-foreground hover:text-foreground ${
                tab === "runs" ? "border-foreground font-medium text-foreground" : ""
              }`}
            >
              运行记录
              <span className="text-xs font-normal tabular-nums text-muted-foreground">
                {runsReady ? runs.length : ""}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              id="task-tab-routines"
              aria-selected={tab === "routines"}
              aria-controls="task-panel-routines"
              onClick={() => setTab("routines")}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent py-2 text-sm text-muted-foreground hover:text-foreground ${
                tab === "routines" ? "border-foreground font-medium text-foreground" : ""
              }`}
            >
              定时任务
              <span className="text-xs font-normal tabular-nums text-muted-foreground">
                {localConnected() && routines.data ? routineRows.length : ""}
              </span>
              {routinesFailed ? (
                <span
                  className="inline-block size-1.5 rounded-full bg-destructive"
                  title="有定时任务上次运行失败"
                  aria-label="有定时任务上次运行失败"
                />
              ) : null}
            </button>
          </div>

          <section
            id="task-panel-runs"
            role="tabpanel"
            aria-labelledby="task-tab-runs"
            hidden={tab !== "runs"}
          >
            <RunsPanel
              runs={runs}
              loading={active.isPending || recent.isPending}
              error={active.error ?? recent.error ?? null}
              onRefresh={refreshRuns}
            />
          </section>

          <section
            id="task-panel-routines"
            role="tabpanel"
            aria-labelledby="task-tab-routines"
            hidden={tab !== "routines"}
          >
            <RoutinesPanel
              entries={routineRows}
              loading={routines.isPending}
              error={routines.error ?? null}
              onChanged={refreshAll}
              onRetry={() => void routines.refetch()}
            />
          </section>
        </div>
      </div>
    </div>
  );
}

function RunsPanel({
  runs,
  loading,
  error,
  onRefresh,
}: {
  runs: RunActivityRow[];
  loading: boolean;
  error: unknown;
  onRefresh: () => Promise<unknown>;
}) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<"all" | RunBucket>("all");
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [retrying, setRetrying] = useState(false);
  const [retry, setRetry] = useState<
    Record<string, { state: "pending" | "queued" | "error"; message?: string }>
  >({});
  const peerLetters = usePeerLetters();
  const recentLetters = useMemo(
    () => [...peerLetters].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20),
    [peerLetters],
  );
  const [peerThread, setPeerThread] = useState<string | null>(null);

  const hasActive = runs.some((run) => isActiveRun(run.status));
  useEffect(() => {
    if (!hasActive) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasActive]);

  const counts = useMemo(() => {
    const total: Record<"all" | RunBucket, number> = {
      all: runs.length,
      running: 0,
      waiting: 0,
      failed: 0,
      done: 0,
    };
    for (const run of runs) total[runBoardStatus(run.status).bucket] += 1;
    return total;
  }, [runs]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return runs.filter((run) => {
      if (filter !== "all" && runBoardStatus(run.status).bucket !== filter) return false;
      if (!needle) return true;
      return [
        run.botName,
        run.promptSnippet,
        run.summary,
        run.error,
        run.routineName,
        run.groupName,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [runs, filter, query]);

  const groups = useMemo(() => groupRunsByDay(visible), [visible]);

  const openChat = (run: RunActivityRow) => {
    navigate(run.groupId ? `/app/g/${run.groupId}` : `/app/${run.botId}`);
  };
  const retryRun = async (run: RunActivityRow) => {
    setRetry((current) => ({ ...current, [run.runId]: { state: "pending" } }));
    try {
      const client = await localTaskBoard();
      await client.retryRun(run.runId);
      setRetry((current) => ({ ...current, [run.runId]: { state: "queued" } }));
      window.setTimeout(() => {
        setRetry((current) => {
          if (current[run.runId]?.state !== "queued") return current;
          const next = { ...current };
          delete next[run.runId];
          return next;
        });
      }, 3000);
      void onRefresh();
    } catch (cause) {
      setRetry((current) => ({
        ...current,
        [run.runId]: { state: "error", message: errorText(cause, "重试失败") },
      }));
    }
  };
  const tryAgain = () => {
    setRetrying(true);
    void onRefresh().finally(() => setRetrying(false));
  };

  const errorMessage = error ? errorText(error, "读取运行记录失败") : null;

  return (
    <>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-4">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="按状态筛选">
          {FILTERS.map((item) => {
            const pressed = filter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={pressed}
                onClick={() => setFilter(item.key)}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-[3px] text-xs leading-[18px] ${
                  pressed
                    ? "border-foreground bg-foreground text-background"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {item.label}
                <span className="tabular-nums opacity-70">{counts[item.key]}</span>
              </button>
            );
          })}
        </div>
        <label className="relative block md:w-[196px] md:shrink-0">
          <Search
            aria-hidden
            className="pointer-events-none absolute start-2.5 top-[9px] size-3.5 text-muted-foreground"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索任务或 Bot"
            aria-label="搜索运行记录"
            className="h-8 w-full rounded-[10px] border border-border bg-transparent ps-[30px] pe-2.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:shadow-[0_0_0_1px_var(--ring)]"
          />
        </label>
      </div>

      {errorMessage ? (
        <div className="mt-4 rounded-xl border border-border px-4 py-6" role="alert">
          <p className="text-[13px] text-destructive">{errorMessage}</p>
          <button
            type="button"
            disabled={retrying}
            onClick={tryAgain}
            className="mt-2 h-[26px] rounded-lg border border-border px-2.5 text-xs leading-none hover:bg-accent disabled:text-muted-foreground"
          >
            重试
          </button>
        </div>
      ) : loading && runs.length === 0 ? (
        <div className="mt-4 rounded-xl border border-border">
          <p className="py-11 text-center text-[13px] text-muted-foreground" role="status">
            正在加载运行记录…
          </p>
        </div>
      ) : runs.length === 0 ? (
        <div className="mt-4 rounded-xl border border-border">
          <p className="py-11 text-center text-[13px] text-muted-foreground">还没有运行记录</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="mt-4 rounded-xl border border-border">
          <p className="py-11 text-center text-[13px] text-muted-foreground" role="status">
            没有符合条件的运行记录
          </p>
        </div>
      ) : (
        groups.map((group) => (
          <div key={group.key}>
            <div className="flex items-baseline justify-between px-0.5 pb-2 pt-[18px] text-xs text-muted-foreground">
              <span>
                {group.label} · {group.runs.length} 条
              </span>
            </div>
            <div className="overflow-hidden rounded-xl border border-border">
              {group.runs.map((run, index) => (
                <div key={run.runId} className={index > 0 ? "border-t border-border" : undefined}>
                  <RunRow
                    run={run}
                    now={now}
                    retry={retry[run.runId]}
                    onRetry={() => void retryRun(run)}
                    onOpen={() => openChat(run)}
                  />
                </div>
              ))}
            </div>
          </div>
        ))
      )}

      {recentLetters.length > 0 ? (
        <details className="mt-6 text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Bot 往来 · {recentLetters.length}
          </summary>
          <div className="mt-2 overflow-hidden rounded-xl border border-border">
            {recentLetters.map((letter, index) => (
              <button
                key={letter.id}
                type="button"
                data-testid="task-board-peer-row"
                onClick={() => setPeerThread(letter.rootRequestId)}
                className={`flex w-full items-baseline gap-2 px-4 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${index > 0 ? "border-t border-border" : ""}`}
              >
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-foreground">{letter.fromBotName}</span>
                  <span className="text-muted-foreground"> → </span>
                  <span className="font-medium text-foreground">{letter.toBotName}</span>
                  <span className="text-muted-foreground">
                    {" · "}
                    {peerTypeLabel(letter.type)}
                    {" · "}
                    {letter.subject || "（无主题）"}
                  </span>
                </span>
                <PeerStatusBadge letter={letter} />
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatRelativeTime(new Date(letter.createdAt).toISOString())}
                </span>
              </button>
            ))}
          </div>
        </details>
      ) : null}
      {peerThread ? (
        <PeerThreadDialog
          letters={peerLetters.filter((letter) => letter.rootRequestId === peerThread)}
          onClose={() => setPeerThread(null)}
        />
      ) : null}
    </>
  );
}

function originLabel(run: RunActivityRow): string {
  switch (run.origin) {
    case "routine":
      return run.routineName ? `来自「${run.routineName}」` : "来自定时任务";
    case "idle_review":
      return "来自「空闲复盘」";
    case "delegation":
      return "来自其他 Bot";
    default:
      return run.groupName ? `来自群聊「${run.groupName}」` : "手动触发";
  }
}

function RunRow({
  run,
  now,
  retry,
  onRetry,
  onOpen,
}: {
  run: RunActivityRow;
  now: number;
  retry?: { state: "pending" | "queued" | "error"; message?: string };
  onRetry: () => void;
  onOpen: () => void;
}) {
  const { i18n } = useLingui();
  const locale = i18n.locale || "en";
  const status = runBoardStatus(run.status);
  const active = isActiveRun(run.status);
  const elapsed = active ? runElapsedMs(run, now) : null;
  const endClock = runEndClock(run);
  const tokens =
    run.usage && run.usage.total > 0 ? `${formatTokens(run.usage.total)} tok` : "";
  const hint = runTimeHint(run);
  const failedSummary =
    run.error && (run.status === "failed" || run.status === "cancelled" || run.status === "waiting_input")
      ? normalizeRunError(run.error, translateRunError, locale).summary
      : null;
  const summary = failedSummary ?? run.summary ?? null;
  const meta = summary ? `${summary} · ${originLabel(run)}` : originLabel(run);
  const retryable = run.status === "failed" && run.retryable === true;
  const retryFailed = retry?.state === "error" && retry.message;
  const secondary = retryFailed ? retry.message : meta;

  const openOnKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen();
    }
  };

  return (
    <div
      role="link"
      tabIndex={0}
      aria-label={`打开会话：${run.botName} · ${run.promptSnippet}`}
      onClick={onOpen}
      onKeyDown={openOnKey}
      data-testid="task-board-run"
      data-status={run.status}
      className="relative cursor-pointer outline-none hover:bg-muted/40 focus-visible:bg-muted/40"
    >
      <span aria-hidden className={`absolute inset-y-0 left-0 w-0.5 ${status.bar}`} />
      <div className="grid h-[62px] grid-cols-[76px_minmax(0,1fr)_92px] items-center gap-3 ps-3.5 pe-4 sm:grid-cols-[92px_minmax(0,1fr)_104px] sm:gap-3.5">
        <span
          className={`whitespace-nowrap text-xs leading-[22px] tabular-nums ${status.tone}`}
        >
          {status.label}
          {elapsed !== null ? <span className="ms-1.5">{formatElapsed(elapsed)}</span> : null}
        </span>
        <div className="min-w-0">
          <div
            className="truncate text-sm font-medium leading-[22px]"
            title={`${run.botName} · ${run.promptSnippet}`}
          >
            {run.botName} · {run.promptSnippet}
          </div>
          <div
            role={retryFailed ? "alert" : undefined}
            className={`truncate text-[13px] leading-[20px] ${
              retryFailed ? "text-destructive" : "text-muted-foreground"
            }`}
            title={secondary}
          >
            {secondary}
          </div>
        </div>
        <div
          className="flex flex-col items-end text-right"
          title={hint || undefined}
        >
          <span className="whitespace-nowrap text-xs leading-[20px] tabular-nums text-muted-foreground">
            {endClock}
          </span>
          {retryable ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onRetry();
              }}
              disabled={retry?.state === "pending" || retry?.state === "queued"}
              className="whitespace-nowrap text-xs leading-[18px] text-link hover:underline disabled:cursor-default disabled:text-muted-foreground disabled:no-underline"
            >
              {retry?.state === "pending"
                ? "重试中…"
                : retry?.state === "queued"
                  ? "已排队"
                  : "重试"}
            </button>
          ) : (
            <span className="min-h-[18px] whitespace-nowrap text-[11px] leading-[18px] tabular-nums text-muted-foreground/80">
              {tokens}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function RoutinesPanel({
  entries,
  loading,
  error,
  onChanged,
  onRetry,
}: {
  entries: RoutineOverviewEntry[];
  loading: boolean;
  error: unknown;
  onChanged: () => Promise<unknown>;
  onRetry: () => void;
}) {
  if (!localConnected()) {
    return (
      <div className="rounded-xl border border-border">
        <p className="px-6 py-10 text-center text-[13px] text-muted-foreground">
          定时任务清单在桌面端提供
        </p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="rounded-xl border border-border px-4 py-6" role="alert">
        <p className="text-[13px] text-destructive">{errorText(error, "读取定时任务失败")}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 h-[26px] rounded-lg border border-border px-2.5 text-xs leading-none hover:bg-accent"
        >
          重试
        </button>
      </div>
    );
  }
  if (loading && entries.length === 0) {
    return (
      <div className="rounded-xl border border-border">
        <p className="py-11 text-center text-[13px] text-muted-foreground" role="status">
          正在加载定时任务…
        </p>
      </div>
    );
  }
  if (entries.length === 0) {
    return (
      <div className="rounded-xl border border-border">
        <p className="py-11 text-center text-[13px] text-muted-foreground">还没有定时任务</p>
      </div>
    );
  }
  const { scheduled, unscheduled } = useMemo(
    () => groupRoutinesByNextRun(entries),
    [entries],
  );
  const onDemand = unscheduled.filter((entry) => entry.kind === "idle-review" || entry.enabled);
  const paused = unscheduled.filter((entry) => entry.kind !== "idle-review" && !entry.enabled);

  return (
    <div>
      {scheduled.map((group) => (
        <section key={group.key}>
          <div className="flex items-baseline justify-between px-0.5 pb-2 pt-[18px] text-xs text-muted-foreground">
            <span>
              {group.label} · {group.entries.length} 个
            </span>
          </div>
          <div className="overflow-hidden rounded-xl border border-border">
            {group.entries.map((entry, index) => (
              <TimelineEntry
                key={entry.id}
                entry={entry}
                time={formatClock(entry.nextRunAt ?? undefined)}
                onChanged={onChanged}
                className={index > 0 ? "border-t border-border" : undefined}
              />
            ))}
          </div>
        </section>
      ))}
      {onDemand.length > 0 ? (
        <section>
          <div className="flex items-baseline justify-between px-0.5 pb-2 pt-[18px] text-xs text-muted-foreground">
            <span>不按时间运行 · {onDemand.length} 个</span>
          </div>
          <div className="overflow-hidden rounded-xl border border-border">
            {onDemand.map((entry, index) => (
              <TimelineEntry
                key={entry.id}
                entry={entry}
                time={entry.kind === "idle-review" ? "按需" : "—"}
                onChanged={onChanged}
                className={index > 0 ? "border-t border-border" : undefined}
              />
            ))}
          </div>
        </section>
      ) : null}
      {paused.length > 0 ? (
        <section>
          <div className="flex items-baseline justify-between px-0.5 pb-2 pt-[18px] text-xs text-muted-foreground">
            <span>已停用 · {paused.length} 个</span>
          </div>
          <div className="overflow-hidden rounded-xl border border-border">
            {paused.map((entry, index) => (
              <TimelineEntry
                key={entry.id}
                entry={entry}
                time="—"
                onChanged={onChanged}
                className={index > 0 ? "border-t border-border" : undefined}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function TimelineEntry({
  entry,
  time,
  onChanged,
  className,
}: {
  entry: RoutineOverviewEntry;
  time: string;
  onChanged: () => Promise<unknown>;
  className?: string;
}) {
  const dot = entry.running
    ? "bg-status-working"
    : entry.last?.outcome === "failed"
      ? "bg-destructive"
      : entry.enabled
        ? "bg-foreground/65"
        : "bg-muted-foreground/45";
  return (
    <div className={`group flex hover:bg-muted/40 ${className ?? ""}`} data-testid="task-board-routine">
      <div className="w-[54px] shrink-0 pe-2 pt-[13px] text-right text-xs leading-[18px] tabular-nums text-muted-foreground sm:w-[64px] sm:pe-3">
        {time}
      </div>
      <div aria-hidden className="relative w-4 shrink-0 self-stretch">
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border" />
        <span
          className={`absolute left-1/2 top-[18px] size-2 -translate-x-1/2 rounded-full ${dot}`}
        />
      </div>
      <div className="min-w-0 flex-1">
        <RoutineRow entry={entry} onChanged={onChanged} />
      </div>
    </div>
  );
}

function RoutineRow({
  entry,
  onChanged,
}: {
  entry: RoutineOverviewEntry;
  onChanged: () => Promise<unknown>;
}) {
  const { i18n } = useLingui();
  const locale = i18n.locale || "en";
  const [enabled, setEnabled] = useState(entry.enabled);
  const [action, setAction] = useState<"toggle" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => setEnabled(entry.enabled), [entry.enabled]);

  const cadence = scheduleText(entry.schedule, cronLabels(locale));
  const next =
    entry.enabled && entry.nextRunAt !== null ? ` · 下次 ${formatMoment(entry.nextRunAt)}` : "";
  const reason = entry.disabledReason ? ` · ${entry.disabledReason}` : "";
  const last = describeLast(entry, locale);

  const toggle = async (nextValue: boolean) => {
    if (action) return;
    setAction("toggle");
    setError(null);
    setNote(null);
    setEnabled(nextValue);
    try {
      const client = await localTaskBoard();
      if (entry.kind === "idle-review") await client.setIdleReviewEnabled(nextValue);
      else await client.setRoutineEnabled(entry.id, nextValue);
      await onChanged();
    } catch (cause) {
      setEnabled(!nextValue);
      setError(errorText(cause, "未能保存开关"));
    } finally {
      setAction(null);
    }
  };

  const runNow = async () => {
    if (action) return;
    setAction("run");
    setError(null);
    setNote(null);
    try {
      const client = await localTaskBoard();
      if (entry.kind === "idle-review") {
        const result = await client.runIdleReviewNow();
        setNote(result.result === "running" ? "正在复盘" : "已开始");
      } else {
        const result = await client.runRoutineNow(entry.id);
        if (result.deferred) setNote("等 Bot 空闲后运行");
        else setNote(result.started ? "已开始" : "已提交");
      }
      await onChanged();
    } catch (cause) {
      setError(errorText(cause, "未能立即运行"));
    } finally {
      setAction(null);
    }
  };

  const busy = action !== null;
  const runningNow = entry.running || action === "run";

  return (
    <div className="py-3 pe-4">
      <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center md:gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-medium">{entry.name}</span>
            {entry.source === "system" ? (
              <span className="rounded-md border border-border px-1.5 py-px text-[11px] leading-4 text-muted-foreground">
                系统
              </span>
            ) : null}
            {entry.running ? <span className="text-xs text-status-working">运行中</span> : null}
          </div>
          <div className="mt-0.5 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
            {entry.botName} · {cadence}
            {next}
            {reason}
          </div>
          <div
            className={`mt-px line-clamp-1 text-[12.5px] [overflow-wrap:anywhere] ${
              last.tone === "error" ? "text-destructive" : "text-muted-foreground"
            }`}
            title={last.title}
          >
            {last.text}
          </div>
        </div>
        <div className="flex items-center gap-2.5 md:justify-end">
          <button
            type="button"
            onClick={() => void runNow()}
            disabled={busy || entry.running}
            className="h-[26px] whitespace-nowrap rounded-lg border border-border px-2.5 text-xs leading-none hover:bg-accent disabled:cursor-default disabled:text-muted-foreground"
          >
            {runningNow ? "运行中…" : "立即运行"}
          </button>
          <Switch
            aria-label={`启用 ${entry.name}`}
            checked={enabled}
            disabled={!entry.toggleable || action === "toggle"}
            onCheckedChange={(nextValue) => void toggle(nextValue)}
          />
        </div>
      </div>
      {error ?? note ? (
        <p
          role={error ? "alert" : "status"}
          className={`mt-1.5 text-xs ${error ? "text-destructive" : "text-muted-foreground"}`}
        >
          {error ?? note}
        </p>
      ) : null}
    </div>
  );
}

/** One line describing the latest outcome of a routine or the idle review. */
function describeLast(
  entry: RoutineOverviewEntry,
  locale: string,
): { text: string; tone: "default" | "error"; title?: string } {
  const last = entry.last;
  if (!last) return { text: "还没有运行记录", tone: "default" };
  const when = formatMoment(last.at);
  if (last.outcome === "failed") {
    const reason = last.error
      ? normalizeRunError(last.error, translateRunError, locale).summary
      : "未确认完成";
    return { text: `上次失败 · ${when} · ${reason}`, tone: "error", title: reason };
  }
  if (last.outcome === "cancelled") {
    return {
      text: `上次已取消 · ${when}${last.error ? ` · ${last.error}` : ""}`,
      tone: "default",
      title: last.error ?? undefined,
    };
  }
  const parts = [`上次完成 · ${when}`];
  const duration = outcomeDuration(last.startedAt, last.completedAt);
  if (duration) parts.push(duration);
  if (last.usage && last.usage.total > 0) parts.push(`${formatTokens(last.usage.total)} tok`);
  if (last.summary) parts.push(last.summary);
  return { text: parts.join(" · "), tone: "default", title: last.summary ?? undefined };
}
