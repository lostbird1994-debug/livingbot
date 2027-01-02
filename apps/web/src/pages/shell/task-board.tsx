import { useLingui } from "@lingui/react/macro";
import type { Bot, RoutineOverviewEntry, RunActivityRow } from "@livingbot/contracts";
import { isChinaWorkdayCron, isRetryableError, normalizeRunError } from "@livingbot/core";
import { BotAvatar, Switch, toast } from "@livingbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Clock,
  FileText,
  Pause,
  Play,
  RefreshCw,
  Search,
} from "lucide-react";
import type { KeyboardEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  PeerStatusBadge,
  PeerThreadDialog,
  peerTypeLabel,
  usePeerLetters,
} from "../../components/peer-letters";
import { cronLabels } from "../../lib/cron";
import type { RoutineBulkResult } from "../../lib/local-tasks";
import { localTaskBoard } from "../../lib/local-tasks";
import { localConnected, useLocalJournalRefresh } from "../../lib/local-workbench";
import { useSpaceQueries } from "../../lib/query";
import { formatRelativeTime } from "../../lib/relative-time";
import { translateRunError } from "../../lib/run-error";
import {
  formatClock,
  formatClockSeconds,
  formatElapsed,
  formatMoment,
  formatTokens,
  groupRoutinesByNextRun,
  groupRunsByDay,
  isActiveRun,
  outcomeDuration,
  runBoardStatus,
  runDayKey,
  runDurationText,
  runElapsedMs,
  runEndClock,
  runTimeHint,
  scheduleText,
} from "../../lib/task-board";
import { errorText } from "../../lib/user-error";
import type { TaskTodosHandle, TaskTodosSummary } from "./task-board-todos";
import { TaskTodosPanel } from "./task-board-todos";
import { FilterMenu } from "./filter-menu";

const ROUTINES_KEY = ["local-task-routines"] as const;

type TaskTab = "todos" | "routines" | "runs";
const TASK_TAB_ORDER: TaskTab[] = ["todos", "routines", "runs"];

type RetryState = { state: "pending" | "queued" | "error"; message?: string };

/** Routines switched off by the last "pause all" press, kept so "restore" only re-enables those. */
type BulkSnapshot = { ids: string[]; title: string; at: number };

type RoutineCadence = "daily" | "weekly" | "monthly" | "interval" | "once" | "idle" | "other";
type RoutineSourceFilter = "system" | "user";
type RunKindFilter = "routine" | "private" | "group" | "idle" | "delegation" | "background";

const ROUTINE_CADENCE_ORDER: RoutineCadence[] = [
  "daily",
  "weekly",
  "monthly",
  "interval",
  "once",
  "idle",
  "other",
];
const ROUTINE_CADENCE_LABELS: Record<RoutineCadence, string> = {
  daily: "每天",
  weekly: "每周",
  monthly: "每月",
  interval: "按间隔",
  once: "单次",
  idle: "按需 / 闲时",
  other: "其他周期",
};
const ROUTINE_CADENCE_ADJ: Record<RoutineCadence, string> = {
  daily: "每天执行",
  weekly: "每周执行",
  monthly: "每月执行",
  interval: "按间隔执行",
  once: "单次",
  idle: "按需",
  other: "其他周期",
};
const ROUTINE_SOURCE_ORDER: RoutineSourceFilter[] = ["system", "user"];
const ROUTINE_SOURCE_LABELS: Record<RoutineSourceFilter, string> = {
  system: "系统内置",
  user: "用户创建",
};
const RUN_KIND_ORDER: RunKindFilter[] = ["routine", "background", "private", "group", "idle", "delegation"];
const RUN_KIND_LABELS: Record<RunKindFilter, string> = {
  routine: "定时任务",
  private: "私聊",
  group: "群聊",
  idle: "空闲复盘",
  delegation: "其他 Bot",
  background: "后台任务",
};

/** Which broad cadence a routine's schedule falls into, for the toolbar filter. */
function routineCadence(entry: RoutineOverviewEntry): RoutineCadence {
  if (entry.kind === "idle-review") return "idle";
  const schedule = entry.schedule;
  if (schedule.kind === "idle") return "idle";
  if (schedule.kind === "at") return "once";
  if (schedule.kind === "every") return "interval";
  if (isChinaWorkdayCron(schedule.expr)) return "weekly";
  const fields = schedule.expr.trim().split(/\s+/);
  if (fields.length !== 5) return "once";
  const [, hour = "*", day = "*", month = "*", dow = "*"] = fields;
  if (month !== "*") return "other";
  if (day === "*" && dow === "*") {
    if (hour === "*" || /[/,\-]/.test(hour)) return "interval";
    return "daily";
  }
  if (day === "*" && dow !== "*") return "weekly";
  if (dow === "*" && /^\d+$/.test(day)) return "monthly";
  if (dow === "*" && /[/,\-]/.test(day)) return "interval";
  return "other";
}

/** What kind of task a run was: a routine, a chat, a group chat, idle review or another Bot. */
function runKind(run: RunActivityRow): RunKindFilter {
  if (run.origin === "routine") return "routine";
  if (run.origin === "idle_review") return "idle";
  if (run.origin === "delegation") return "delegation";
  if (run.origin === "background") return "background";
  return run.groupName ? "group" : "private";
}

function bulkNote(message: string, result: RoutineBulkResult): string {
  const untouched = result.skipped.length + result.failed.length;
  return untouched > 0 ? `${message}（另有 ${untouched} 个没改动）` : message;
}

/** The "任务" workspace view: what is running now, what ran before, the routines schedule and to-dos. */
export function TaskBoard({ bots }: { bots: Bot[] }) {
  const [tab, setTab] = useState<TaskTab>("todos");
  // To-dos cover every space, so once opened they stay mounted to keep their summary and filters.
  const [todosMounted, setTodosMounted] = useState(true);
  const [todoSummary, setTodoSummary] = useState<TaskTodosSummary | null>(null);
  const [todosUpdatedAt, setTodosUpdatedAt] = useState(0);
  const [routineQuery, setRoutineQuery] = useState("");
  const [routineBot, setRoutineBot] = useState<string | null>(null);
  const [routineCadence, setRoutineCadence] = useState<RoutineCadence | null>(null);
  const [routineSource, setRoutineSource] = useState<RoutineSourceFilter | null>(null);
  const [runQuery, setRunQuery] = useState("");
  const [bulkSnapshot, setBulkSnapshot] = useState<BulkSnapshot | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const { i18n } = useLingui();
  const locale = i18n.locale || "en";
  const todosRef = useRef<TaskTodosHandle>(null);
  const runsTabRef = useRef<HTMLButtonElement>(null);
  const routinesTabRef = useRef<HTMLButtonElement>(null);
  const todosTabRef = useRef<HTMLButtonElement>(null);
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
  useLocalJournalRefresh(["tasks.changed", "routines.changed", "runs.changed", "kernel.ready"], async () => {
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
  const visibleRoutines = useMemo(
    () =>
      routinesMatching(
        routineRows,
        routineBot,
        routineCadence,
        routineSource,
        routineQuery,
        locale,
      ),
    [routineRows, routineBot, routineCadence, routineSource, routineQuery, locale],
  );
  const bulkEnabled = useMemo(
    () => visibleRoutines.filter((entry) => entry.toggleable && entry.enabled),
    [visibleRoutines],
  );
  const bulkDisabled = useMemo(
    () => visibleRoutines.filter((entry) => entry.toggleable && !entry.enabled),
    [visibleRoutines],
  );
  const bulkFiltered =
    routineBot !== null ||
    routineCadence !== null ||
    routineSource !== null ||
    routineQuery.trim() !== "";
  const bulkMode: "restore" | "pause" | "enable" | "none" = bulkSnapshot
    ? "restore"
    : bulkEnabled.length > 0
      ? "pause"
      : bulkDisabled.length > 0
        ? "enable"
        : "none";
  const bulkLabel =
    bulkMode === "restore"
      ? "恢复原样"
      : bulkMode === "pause"
        ? bulkFiltered
          ? `暂停这 ${bulkEnabled.length} 个`
          : "全部暂停"
        : bulkMode === "enable"
          ? bulkFiltered
            ? `开启这 ${bulkDisabled.length} 个`
            : "全部开启"
          : "全部暂停";

  // Once the last paused routine is switched back on by hand, the snapshot no longer describes anything.
  // Wait for a fresh overview first: right after pausing, the cached rows still read "enabled".
  useEffect(() => {
    if (!bulkSnapshot || routineRows.length === 0) return;
    if (routines.dataUpdatedAt <= bulkSnapshot.at) return;
    const byId = new Map(routineRows.map((entry) => [entry.id, entry]));
    if (bulkSnapshot.ids.every((id) => byId.get(id)?.enabled !== false)) setBulkSnapshot(null);
  }, [routineRows, routines.dataUpdatedAt, bulkSnapshot]);

  const scopeTitle = () => {
    if (routineQuery.trim()) return `匹配「${routineQuery.trim()}」的`;
    const parts: string[] = [];
    if (routineBot !== null) {
      const name = routineRows.find((entry) => entry.botId === routineBot)?.botName;
      parts.push(`「${name ?? "这个 Bot"}」`);
    }
    if (routineSource !== null) parts.push(ROUTINE_SOURCE_LABELS[routineSource]);
    if (routineCadence !== null) parts.push(ROUTINE_CADENCE_ADJ[routineCadence]);
    return parts.length > 0 ? `${parts.join("")}的` : "全部";
  };

  const restoreBulk = async (snapshot: BulkSnapshot) => {
    setBulkBusy(true);
    try {
      const client = await localTaskBoard();
      const result = await client.setRoutinesEnabled(snapshot.ids, true);
      setBulkSnapshot(null);
      await refreshAll();
      toast(bulkNote(`已恢复 ${result.changed.length} 个定时任务`, result));
    } catch (cause) {
      toast.error(errorText(cause, "没能恢复定时任务"));
    } finally {
      setBulkBusy(false);
    }
  };

  const applyBulk = async () => {
    if (bulkBusy || bulkMode === "none") return;
    if (bulkMode === "restore") {
      if (bulkSnapshot) await restoreBulk(bulkSnapshot);
      return;
    }
    const ids = (bulkMode === "pause" ? bulkEnabled : bulkDisabled).map((entry) => entry.id);
    if (ids.length === 0) return;
    setBulkBusy(true);
    try {
      const client = await localTaskBoard();
      const result = await client.setRoutinesEnabled(ids, bulkMode !== "pause");
      if (bulkMode === "pause") {
        const snapshot: BulkSnapshot = {
          ids: result.changed,
          title: scopeTitle(),
          at: routines.dataUpdatedAt,
        };
        if (snapshot.ids.length > 0) {
          setBulkSnapshot(snapshot);
          toast(bulkNote(`已暂停 ${result.changed.length} 个定时任务`, result), {
            duration: 6000,
            action: { label: "撤销", onClick: () => void restoreBulk(snapshot) },
          });
        } else {
          toast.error("没有暂停成功，请稍后再试");
        }
      } else {
        toast(bulkNote(`已开启 ${result.changed.length} 个定时任务`, result));
      }
      await refreshAll();
    } catch (cause) {
      toast.error(errorText(cause, bulkMode === "pause" ? "没能暂停定时任务" : "没能开启定时任务"));
    } finally {
      setBulkBusy(false);
    }
  };

  const runningCount = useMemo(() => runs.filter((run) => isActiveRun(run.status)).length, [runs]);

  // "Last updated" is shown to the second so a manual refresh always has visible feedback.
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0);
  useEffect(() => {
    const stamp =
      tab === "runs"
        ? Math.max(active.dataUpdatedAt, recent.dataUpdatedAt)
        : tab === "routines"
          ? routines.dataUpdatedAt
          : todosUpdatedAt;
    if (stamp > 0) setUpdatedAt(stamp);
  }, [tab, active.dataUpdatedAt, recent.dataUpdatedAt, routines.dataUpdatedAt, todosUpdatedAt]);

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const started = Date.now();
    try {
      if (tab === "runs") await refreshRuns();
      else if (tab === "routines") await routines.refetch();
      else await todosRef.current?.refresh();
    } finally {
      // Keep the spinner long enough to read (Doherty threshold) instead of a one-frame flash.
      const wait = Math.max(0, 360 - (Date.now() - started));
      window.setTimeout(() => setRefreshing(false), wait);
    }
  };

  const selectTab = (next: TaskTab) => {
    setTab(next);
    if (next === "todos") setTodosMounted(true);
  };

  const focusTab = (next: TaskTab) => {
    if (next === "runs") runsTabRef.current?.focus();
    else if (next === "routines") routinesTabRef.current?.focus();
    else todosTabRef.current?.focus();
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = TASK_TAB_ORDER.indexOf(tab);
    const step = event.key === "ArrowRight" ? 1 : -1;
    const next = TASK_TAB_ORDER[(index + step + TASK_TAB_ORDER.length) % TASK_TAB_ORDER.length]!;
    selectTab(next);
    focusTab(next);
  };

  const tabClass = (selected: boolean) =>
    `-mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent py-2.5 text-sm transition-colors ${
      selected
        ? "border-foreground font-medium text-foreground"
        : "text-muted-foreground hover:text-foreground"
    }`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 px-5 md:px-7">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="text-[15px] font-medium">任务</h1>
          {runningCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-status-working/30 bg-status-working/10 px-2 py-0.5 text-[11.5px] leading-4 text-status-working">
              <span className="relative flex size-1.5" aria-hidden>
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-status-working opacity-60 motion-reduce:hidden" />
                <span className="relative inline-flex size-1.5 rounded-full bg-status-working" />
              </span>
              {runningCount} 个正在运行
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {refreshing
              ? "刷新中…"
              : updatedAt > 0
                ? `更新于 ${formatClockSeconds(updatedAt)}`
                : ""}
          </span>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            aria-label="刷新任务"
            title="刷新"
            className="grid size-7 place-items-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
        </div>
      </header>
      <div className="rk-scroll flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1680px] px-5 pb-20 pt-2 md:px-8 xl:px-10">
          <div className="sticky top-0 z-20 -mx-5 mb-4 flex items-center border-b border-border bg-background/95 px-5 backdrop-blur md:-mx-8 md:px-8 xl:-mx-10 xl:px-10">
            <div
              className="flex gap-7"
              role="tablist"
              aria-label="任务视图"
              onKeyDown={onTabKeyDown}
            >
            <button
              ref={todosTabRef}
              type="button"
              role="tab"
              id="task-tab-todos"
              aria-selected={tab === "todos"}
              aria-controls="task-panel-todos"
              tabIndex={tab === "todos" ? 0 : -1}
              onClick={() => selectTab("todos")}
              className={tabClass(tab === "todos")}
            >
              待办清单
              {todoSummary && todoSummary.open > 0 ? (
                <span aria-hidden className="size-1.5 rounded-[2px] bg-[#cf4b45]" title="有待办" />
              ) : null}
            </button>
            <button
              ref={routinesTabRef}
              type="button"
              role="tab"
              id="task-tab-routines"
              aria-selected={tab === "routines"}
              aria-controls="task-panel-routines"
              tabIndex={tab === "routines" ? 0 : -1}
              onClick={() => selectTab("routines")}
              className={tabClass(tab === "routines")}
            >
              定时任务
              {routinesFailed ? (
                <span
                  className="inline-block size-1.5 rounded-full bg-destructive"
                  title="有定时任务上次运行失败"
                  aria-label="有定时任务上次运行失败"
                />
              ) : null}
            </button>
            <button
              ref={runsTabRef}
              type="button"
              role="tab"
              id="task-tab-runs"
              aria-selected={tab === "runs"}
              aria-controls="task-panel-runs"
              tabIndex={tab === "runs" ? 0 : -1}
              onClick={() => selectTab("runs")}
              className={tabClass(tab === "runs")}
            >
              运行记录
              {runningCount > 0 ? (
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-status-working"
                  title="有任务正在运行"
                />
              ) : null}
            </button>
            </div>
          </div>

          <section
            id="task-panel-todos"
            role="tabpanel"
            aria-labelledby="task-tab-todos"
            hidden={tab !== "todos"}
          >
            {todosMounted ? (
              <TaskTodosPanel
                ref={todosRef}
                bots={bots}
                active={tab === "todos"}
                onSummary={setTodoSummary}
                onUpdatedAt={setTodosUpdatedAt}
              />
            ) : null}
          </section>

          <section
            id="task-panel-routines"
            role="tabpanel"
            aria-labelledby="task-tab-routines"
            hidden={tab !== "routines"}
          >
            <RoutinesPanel
              entries={routineRows}
              visibleEntries={visibleRoutines}
              bots={bots}
              botFilter={routineBot}
              onBotFilter={setRoutineBot}
              cadenceFilter={routineCadence}
              onCadenceFilter={setRoutineCadence}
              sourceFilter={routineSource}
              onSourceFilter={setRoutineSource}
              query={routineQuery}
              onQueryChange={setRoutineQuery}
              bulk={
                localConnected() && routineRows.length > 0
                  ? {
                      label: bulkLabel,
                      restore: bulkMode === "restore",
                      pause: bulkMode === "pause",
                      disabled: bulkBusy || bulkMode === "none",
                      title:
                        bulkFiltered && bulkMode !== "restore"
                          ? `只作用于当前筛选出的 ${visibleRoutines.length} 个定时任务`
                          : undefined,
                      onAction: () => void applyBulk(),
                    }
                  : null
              }
              bulkSnapshot={bulkSnapshot}
              bulkBusy={bulkBusy}
              onRestoreBulk={() => {
                if (bulkSnapshot) void restoreBulk(bulkSnapshot);
              }}
              loading={routines.isPending}
              error={routines.error ?? null}
              onChanged={refreshAll}
              onRetry={() => void routines.refetch()}
            />
          </section>

          <section
            id="task-panel-runs"
            role="tabpanel"
            aria-labelledby="task-tab-runs"
            hidden={tab !== "runs"}
          >
            <RunsPanel
              runs={runs}
              bots={bots}
              query={runQuery}
              onQueryChange={setRunQuery}
              loading={active.isPending || recent.isPending}
              error={active.error ?? recent.error ?? null}
              onRefresh={refreshRuns}
            />
          </section>
        </div>
      </div>
    </div>
  );
}

type ChipBot = { id: string; name: string; bot?: Bot };

/** Bots that actually appear in a list, keeping the sidebar order, with unknown ids appended. */
function chipBotsFor(namesById: Map<string, string>, bots: Bot[]): ChipBot[] {
  const result: ChipBot[] = [];
  const seen = new Set<string>();
  for (const bot of bots) {
    if (!namesById.has(bot.id)) continue;
    result.push({ id: bot.id, name: bot.name, bot });
    seen.add(bot.id);
  }
  for (const [id, name] of namesById) {
    if (seen.has(id)) continue;
    result.push({ id, name });
  }
  return result;
}

/** Bot, cadence, source and free-text filters shared by the routines panel and the bulk action. */
function routinesMatching(
  entries: RoutineOverviewEntry[],
  botFilter: string | null,
  cadenceFilter: RoutineCadence | null,
  sourceFilter: RoutineSourceFilter | null,
  query: string,
  locale: string,
): RoutineOverviewEntry[] {
  const needle = query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (botFilter !== null && entry.botId !== botFilter) return false;
    if (cadenceFilter !== null && routineCadence(entry) !== cadenceFilter) return false;
    if (sourceFilter !== null && entry.source !== sourceFilter) return false;
    if (!needle) return true;
    const haystack = [
      entry.name,
      entry.botName,
      scheduleText(entry.schedule, cronLabels(locale)),
      entry.disabledReason ?? "",
      entry.last?.summary ?? "",
      entry.last?.error ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function dayStamp(date: Date): string {
  return `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`;
}

function startOfLocalDay(date: Date): number {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

/** Short label under a routine's clock time: "19 分钟后", "2 小时后", "明天", "周一", "1月5日". */
function relativeNext(at: number, now: number, todayKey: string, tomorrowKey: string): string {
  if (!Number.isFinite(at)) return "";
  const date = new Date(at);
  const key = runDayKey(date.toISOString());
  if (key === todayKey) {
    const diff = at - now;
    if (diff < 60_000) return diff < -60_000 ? "已到点" : "即将运行";
    if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} 分钟后`;
    return `${Math.max(1, Math.round(diff / 3_600_000))} 小时后`;
  }
  if (key === tomorrowKey) return "明天";
  const days = Math.round((startOfLocalDay(date) - startOfLocalDay(new Date(now))) / 86_400_000);
  if (days > 0 && days < 7) return WEEKDAYS[date.getDay()]!;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function RunsPanel({
  runs,
  bots,
  query,
  onQueryChange,
  loading,
  error,
  onRefresh,
}: {
  runs: RunActivityRow[];
  bots: Bot[];
  query: string;
  onQueryChange: (next: string) => void;
  loading: boolean;
  error: unknown;
  onRefresh: () => Promise<unknown>;
}) {
  const navigate = useNavigate();
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [botFilter, setBotFilter] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<RunKindFilter | null>(null);
  const [peerOpen, setPeerOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [retrying, setRetrying] = useState(false);
  const [retry, setRetry] = useState<Record<string, RetryState>>({});
  const peerLetters = usePeerLetters();
  const recentLetters = useMemo(
    () => [...peerLetters].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20),
    [peerLetters],
  );
  const [peerThread, setPeerThread] = useState<string | null>(null);
  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const botByName = useMemo(() => new Map(bots.map((bot) => [bot.name, bot])), [bots]);
  const botNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const run of runs) if (!map.has(run.botId)) map.set(run.botId, run.botName);
    return map;
  }, [runs]);
  const chipBots = useMemo(() => chipBotsFor(botNames, bots), [botNames, bots]);
  const botCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const run of runs) map.set(run.botId, (map.get(run.botId) ?? 0) + 1);
    return map;
  }, [runs]);
  const kindCounts = useMemo(() => {
    const map = new Map<RunKindFilter, number>();
    for (const run of runs) {
      const kind = runKind(run);
      map.set(kind, (map.get(kind) ?? 0) + 1);
    }
    return map;
  }, [runs]);
  const kindOptions = useMemo(
    () =>
      RUN_KIND_ORDER.filter((kind) => kindCounts.has(kind)).map((kind) => ({
        value: kind,
        label: RUN_KIND_LABELS[kind],
        count: kindCounts.get(kind) ?? 0,
      })),
    [kindCounts],
  );

  const hasLive = useMemo(
    () =>
      runs.some((run) => {
        const bucket = runBoardStatus(run.status).bucket;
        return bucket === "running" || bucket === "waiting";
      }),
    [runs],
  );
  useEffect(() => {
    if (!hasLive) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLive]);

  const totals = useMemo(() => {
    const counts = { all: runs.length, running: 0, waiting: 0, failed: 0, done: 0 };
    for (const run of runs) counts[runBoardStatus(run.status).bucket] += 1;
    return counts;
  }, [runs]);

  const needle = query.trim().toLowerCase();

  const visible = useMemo(() => {
    const spotlight: RunActivityRow[] = [];
    const history: RunActivityRow[] = [];
    for (const run of runs) {
      const bucket = runBoardStatus(run.status).bucket;
      if (botFilter !== null && run.botId !== botFilter) continue;
      if (kindFilter !== null && runKind(run) !== kindFilter) continue;
      if (onlyFailed && bucket !== "failed") continue;
      if (needle) {
        const haystack = [
          run.botName,
          run.promptSnippet,
          run.summary,
          run.error,
          run.routineName,
          run.groupName,
          originLabel(run),
          ...(run.artifacts ?? []),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(needle)) continue;
      }
      if (bucket === "running" || bucket === "waiting") spotlight.push(run);
      else history.push(run);
    }
    // Running work first (oldest = longest running on top), then waiting cards.
    spotlight.sort((a, b) => {
      const bucketA = runBoardStatus(a.status).bucket;
      const bucketB = runBoardStatus(b.status).bucket;
      if (bucketA !== bucketB) return bucketA === "running" ? -1 : 1;
      return Date.parse(a.startedAt ?? a.updatedAt) - Date.parse(b.startedAt ?? b.updatedAt);
    });
    return { spotlight, history };
  }, [runs, botFilter, kindFilter, onlyFailed, needle]);

  const groups = useMemo(() => groupRunsByDay(visible.history), [visible.history]);
  const visibleTotal = visible.spotlight.length + visible.history.length;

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
  const resetFilters = () => {
    setOnlyFailed(false);
    setBotFilter(null);
    setKindFilter(null);
    onQueryChange("");
  };

  const errorMessage = error ? errorText(error, "读取运行记录失败") : null;
  const q = query.trim();
  const botFilterName =
    botFilter === null
      ? ""
      : (botsById.get(botFilter)?.name ?? botNames.get(botFilter) ?? "这个 Bot");
  const filterParts: string[] = [];
  if (botFilter !== null) filterParts.push(`「${botFilterName}」`);
  if (kindFilter !== null) filterParts.push(`「${RUN_KIND_LABELS[kindFilter]}」`);
  const filtersActive = filterParts.length > 0;

  return (
    <div className="lb-qt lb-tb">
      <div className="lb-qt-bar">
        <FilterMenu
          label="按 Bot 筛选运行记录"
          allLabel="全部 Bot"
          total={runs.length}
          value={botFilter}
          onChange={setBotFilter}
          options={chipBots.map((chip) => ({
            value: chip.id,
            label: chip.name,
            bot: chip.bot,
            count: botCounts.get(chip.id) ?? 0,
          }))}
        />
        <FilterMenu
          label="按任务类型筛选运行记录"
          allLabel="全部类型"
          total={runs.length}
          value={kindFilter}
          onChange={(next) => setKindFilter(next as RunKindFilter | null)}
          options={kindOptions}
        />
        <div className="lb-qt-bar-right">
          <label className="lb-qt-search">
            <Search size={13} strokeWidth={1.8} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="搜索运行、Bot 或结果"
              aria-label="搜索运行记录"
            />
          </label>
          <button
            type="button"
            className="lb-qt-ghost"
            aria-pressed={onlyFailed}
            disabled={totals.failed === 0 && !onlyFailed}
            onClick={() => setOnlyFailed((current) => !current)}
          >
            只看失败 <b>{totals.failed}</b>
          </button>
        </div>
      </div>

      {errorMessage ? null : (
        <div className="lb-qt-status">
          {q ? (
            <>
              <span>
                找到 <b>{visibleTotal}</b> 条匹配「{q}」
              </span>
              {filtersActive ? (
                <>
                  <span className="lb-qt-sep" aria-hidden="true">
                    ·
                  </span>
                  <span>只看{filterParts.join("")}</span>
                </>
              ) : null}
              <button type="button" className="lb-qt-link" onClick={() => onQueryChange("")}>
                清除搜索
              </button>
            </>
          ) : onlyFailed ? (
            <>
              <span>
                只看失败 <b>{visibleTotal}</b> 条
              </span>
              <button type="button" className="lb-qt-link" onClick={resetFilters}>
                看全部
              </button>
            </>
          ) : filtersActive ? (
            <>
              <span>
                只看{filterParts.join("")}的 <b>{visibleTotal}</b> 条运行
              </span>
              <button type="button" className="lb-qt-link" onClick={resetFilters}>
                看全部
              </button>
            </>
          ) : (
            <>
              <span>
                共 <b>{runs.length}</b> 条运行
              </span>
              {totals.running > 0 ? (
                <>
                  <span className="lb-qt-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="lb-tb-stat">
                    <span className="lb-tb-sdot is-run" aria-hidden="true" />
                    <b>{totals.running}</b> 个正在进行
                  </span>
                </>
              ) : null}
              {totals.waiting > 0 ? (
                <>
                  <span className="lb-qt-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="lb-tb-stat">
                    <span className="lb-tb-sdot is-wait" aria-hidden="true" />
                    <b>{totals.waiting}</b> 个待你处理
                  </span>
                </>
              ) : null}
              {totals.failed > 0 ? (
                <>
                  <span className="lb-qt-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="lb-tb-stat">
                    <span className="lb-tb-sdot is-bad" aria-hidden="true" />
                    <b>{totals.failed}</b> 个失败
                  </span>
                </>
              ) : null}
            </>
          )}
        </div>
      )}

      {errorMessage ? (
        <div className="lb-qt-state is-error" role="alert">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span>{errorMessage}</span>
          <button type="button" className="lb-qt-btn" disabled={retrying} onClick={tryAgain}>
            重试
          </button>
        </div>
      ) : loading && runs.length === 0 ? (
        <div className="lb-qt-state" role="status">
          <span>正在加载运行记录…</span>
        </div>
      ) : runs.length === 0 ? (
        <div className="lb-qt-hero">
          <div className="lb-qt-hero-ring" aria-hidden="true">
            <Play size={17} strokeWidth={1.8} />
          </div>
          <h3>还没有运行记录</h3>
          <p>和 Bot 聊点什么，或者创建一个定时任务，运行情况会出现在这里。</p>
          <div className="lb-qt-hero-acts">
            <button type="button" className="lb-qt-btn is-primary" onClick={() => navigate("/app")}>
              回到会话
            </button>
          </div>
        </div>
      ) : visibleTotal === 0 ? (
        <div className="lb-qt-hero" role="status">
          <div className="lb-qt-hero-ring" aria-hidden="true">
            <Search size={17} strokeWidth={1.8} />
          </div>
          <h3>没有找到匹配的运行记录</h3>
          <p>
            {q
              ? `没有匹配「${q}」的运行记录，换个词试试，或清空搜索。`
              : "这个筛选下没有运行记录。"}
          </p>
          <div className="lb-qt-hero-acts">
            {q ? (
              <button type="button" className="lb-qt-btn" onClick={() => onQueryChange("")}>
                清除搜索
              </button>
            ) : null}
            {onlyFailed || filtersActive ? (
              <button type="button" className="lb-qt-btn" onClick={resetFilters}>
                看全部
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {visible.spotlight.length > 0 ? (
            <section aria-label="正在进行">
              <div className="lb-tb-day">
                <span className="lb-tb-day-name">正在进行</span>
                <span className="lb-tb-day-date">{visible.spotlight.length} 个</span>
                <span className="lb-tb-day-line" aria-hidden="true" />
              </div>
              <div className="lb-tb-live-grid">
                {visible.spotlight.map((run) => (
                  <LiveRunCard
                    key={run.runId}
                    run={run}
                    bot={botsById.get(run.botId)}
                    now={now}
                    onOpen={() => openChat(run)}
                  />
                ))}
              </div>
            </section>
          ) : null}
          {groups.map((group) => {
            const [year, month, day] = group.key.split("-").map(Number);
            const date = year && month && day ? `${month}月${day}日` : "";
            const relativeDay = group.label === "今天" || group.label === "昨天";
            return (
              <section key={group.key} aria-label={group.label}>
                <div className="lb-tb-day">
                  <span className="lb-tb-day-name">{group.label}</span>
                  {relativeDay && date ? <span className="lb-tb-day-date">{date}</span> : null}
                  <span className="lb-tb-day-line" aria-hidden="true" />
                  <span className="lb-tb-day-count">{group.runs.length} 条</span>
                </div>
                <div className="lb-tb-runs">
                  {group.runs.map((run) => (
                    <RunRow
                      key={run.runId}
                      run={run}
                      bot={botsById.get(run.botId)}
                      now={now}
                      expanded={expanded === run.runId}
                      onToggle={() =>
                        setExpanded((current) => (current === run.runId ? null : run.runId))
                      }
                      retry={retry[run.runId]}
                      onRetry={() => void retryRun(run)}
                      onOpen={() => openChat(run)}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}

      {recentLetters.length > 0 ? (
        <section className="lb-peer" aria-labelledby="task-board-peer-title">
          <button
            type="button"
            className="lb-peer-head"
            aria-expanded={peerOpen}
            aria-controls="task-board-peer-list"
            onClick={() => setPeerOpen((current) => !current)}
          >
            <span id="task-board-peer-title" className="lb-peer-title">
              Bot 之间通讯
            </span>
            <span className="lb-peer-count">{recentLetters.length}</span>
            <span className="lb-peer-hint">{peerOpen ? "收起" : "展开"}</span>
            <ChevronDown size={14} strokeWidth={1.9} className="lb-peer-caret" aria-hidden="true" />
          </button>
          {peerOpen ? (
            <div className="lb-peer-list" id="task-board-peer-list">
              {recentLetters.map((letter) => {
                const fromBot = botByName.get(letter.fromBotName);
                const toBot = botByName.get(letter.toBotName);
                return (
                  <button
                    key={letter.id}
                    type="button"
                    data-testid="task-board-peer-row"
                    onClick={() => setPeerThread(letter.rootRequestId)}
                    className="lb-peer-row"
                  >
                    <span className="lb-peer-route">
                      <span className="lb-peer-av" aria-hidden="true">
                        {fromBot ? (
                          <BotAvatar
                            color={fromBot.color}
                            avatarSet={fromBot.avatarSet}
                            identity={fromBot.id}
                            size={18}
                          />
                        ) : (
                          <span className="lb-peer-initial">{letter.fromBotName.slice(0, 1)}</span>
                        )}
                      </span>
                      <span className="lb-peer-who">{letter.fromBotName}</span>
                      <ArrowRight
                        size={12}
                        strokeWidth={2}
                        className="lb-peer-arrow"
                        aria-hidden="true"
                      />
                      <span className="lb-peer-av" aria-hidden="true">
                        {toBot ? (
                          <BotAvatar
                            color={toBot.color}
                            avatarSet={toBot.avatarSet}
                            identity={toBot.id}
                            size={18}
                          />
                        ) : (
                          <span className="lb-peer-initial">{letter.toBotName.slice(0, 1)}</span>
                        )}
                      </span>
                      <span className="lb-peer-who">{letter.toBotName}</span>
                    </span>
                    <span className="lb-peer-subject">{letter.subject || "（无主题）"}</span>
                    <span className="lb-peer-side">
                      <span className={`lb-peer-type is-${letter.type}`}>
                        {peerTypeLabel(letter.type)}
                      </span>
                      <PeerStatusBadge letter={letter} />
                      <span className="lb-peer-time">
                        {formatRelativeTime(new Date(letter.createdAt).toISOString())}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}
      {peerThread ? (
        <PeerThreadDialog
          letters={peerLetters.filter((letter) => letter.rootRequestId === peerThread)}
          onClose={() => setPeerThread(null)}
        />
      ) : null}
    </div>
  );
}

function originLabel(run: RunActivityRow): string {
  switch (run.origin) {
    case "routine":
      return run.routineName ? `来自定时任务「${run.routineName}」` : "来自定时任务";
    case "idle_review":
      return "来自「空闲复盘」";
    case "delegation":
      return "来自其他 Bot";
    case "background":
      return "来自后台任务";
    default:
      return run.groupName ? `来自群聊「${run.groupName}」` : "来自私聊";
  }
}

/** A run still in flight or waiting for the user: the board's highest-priority card. */
function LiveRunCard({
  run,
  bot,
  now,
  onOpen,
}: {
  run: RunActivityRow;
  bot: Bot | undefined;
  now: number;
  onOpen: () => void;
}) {
  const status = runBoardStatus(run.status);
  const waiting = status.bucket === "waiting";
  const elapsed = runElapsedMs(run, now);
  const tokens = run.usage && run.usage.total > 0 ? `${formatTokens(run.usage.total)} tok` : "";
  const clock =
    elapsed !== null ? `${waiting ? "已等待" : "已运行"} ${formatElapsed(elapsed)}` : status.label;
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
      data-testid="task-board-live-run"
      data-status={run.status}
      className={`lb-tb-live ${waiting ? "is-wait" : "is-run"}`}
    >
      <span className="lb-tb-live-edge" aria-hidden="true" />
      <div className="lb-tb-live-main">
        {bot ? (
          <span className="lb-tb-live-av" aria-hidden="true">
            <BotAvatar color={bot.color} avatarSet={bot.avatarSet} identity={bot.id} size={26} />
          </span>
        ) : null}
        <div className="lb-tb-live-txt">
          <div className="lb-tb-live-title">
            {waiting ? null : <span className="lb-tb-live-pulse" aria-hidden="true" />}
            <span>{run.promptSnippet}</span>
          </div>
          <div className="lb-tb-live-meta" title={originLabel(run)}>
            {run.botName} · {originLabel(run)}
            {tokens ? ` · ${tokens}` : ""}
          </div>
          {waiting && run.summary ? <div className="lb-tb-live-sum">{run.summary}</div> : null}
          <div className="lb-tb-live-clock">{clock}</div>
        </div>
        <span className="lb-tb-live-go">
          {waiting ? "去回复" : "查看对话"}
          <ArrowUpRight className="size-3" aria-hidden="true" />
        </span>
      </div>
    </div>
  );
}

function retryLabel(retry?: RetryState): string {
  if (retry?.state === "pending") return "重试中…";
  if (retry?.state === "queued") return "已排队";
  return "重试";
}

function RunRow({
  run,
  bot,
  now,
  expanded,
  retry,
  onToggle,
  onRetry,
  onOpen,
}: {
  run: RunActivityRow;
  bot: Bot | undefined;
  now: number;
  expanded: boolean;
  retry?: RetryState;
  onToggle: () => void;
  onRetry: () => void;
  onOpen: () => void;
}) {
  const { i18n } = useLingui();
  const locale = i18n.locale || "en";
  const status = runBoardStatus(run.status);
  const active = isActiveRun(run.status);
  const elapsed = active ? runElapsedMs(run, now) : null;
  const endClock = runEndClock(run);
  const duration = runDurationText(run);
  const tokens = run.usage && run.usage.total > 0 ? `${formatTokens(run.usage.total)} tok` : "";
  const artifacts = run.artifacts ?? [];
  const hint = runTimeHint(run);
  const normalized = run.error ? normalizeRunError(run.error, translateRunError, locale) : null;
  const failedSummary =
    normalized &&
    (run.status === "failed" || run.status === "cancelled" || run.status === "waiting_input")
      ? normalized.summary
      : null;
  const origin = originLabel(run);
  const retryFailed = retry?.state === "error" && retry.message;
  const outcome =
    run.status === "failed" ? "failed" : run.status === "cancelled" ? "cancelled" : "done";
  const stateWord =
    run.status === "failed"
      ? "失败"
      : run.status === "cancelled"
        ? "已取消"
        : run.status === "completed"
          ? "成功"
          : status.label;
  const retryable = run.status === "failed" && run.retryable === true;
  const detailId = `run-detail-${run.runId}`;
  const time = endClock || "—";

  return (
    <div
      data-testid="task-board-run"
      data-status={run.status}
      className={`lb-tb-run is-${outcome} ${expanded ? "is-open" : ""}`}
    >
      <span className="lb-tb-run-edge" aria-hidden="true" />
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={detailId}
        className="lb-tb-run-main"
      >
        {bot ? (
          <span className="lb-tb-run-av" aria-hidden="true">
            <BotAvatar color={bot.color} avatarSet={bot.avatarSet} identity={bot.id} size={24} />
          </span>
        ) : null}
        <span className="lb-tb-run-txt">
          <span className="lb-tb-run-title" title={run.promptSnippet}>
            {run.promptSnippet}
          </span>
          {failedSummary ? <span className="lb-tb-run-error">{failedSummary}</span> : null}
          {retryFailed ? (
            <span className="lb-tb-run-error" role="alert">
              {retry.message}
            </span>
          ) : null}
          <span className="lb-tb-run-meta" title={hint || undefined}>
            <span className="lb-tb-run-src">{origin}</span>
            <span className="lb-tb-sep" aria-hidden="true">
              ·
            </span>
            <span>{time}</span>
            {duration ? (
              <>
                <span className="lb-tb-sep" aria-hidden="true">
                  ·
                </span>
                <span>耗时 {duration}</span>
              </>
            ) : null}
            {elapsed !== null ? (
              <>
                <span className="lb-tb-sep" aria-hidden="true">
                  ·
                </span>
                <span>已运行 {formatElapsed(elapsed)}</span>
              </>
            ) : null}
            {tokens ? (
              <>
                <span className="lb-tb-sep" aria-hidden="true">
                  ·
                </span>
                <span>{tokens}</span>
              </>
            ) : null}
            {artifacts.length > 0 ? (
              <>
                <span className="lb-tb-sep" aria-hidden="true">
                  ·
                </span>
                <span>{artifacts.length} 个文件</span>
              </>
            ) : null}
          </span>
        </span>
        <span className="lb-tb-run-right">
          <span className="lb-tb-run-state">{stateWord}</span>
          <span className="lb-tb-run-chev" aria-hidden="true">
            <ChevronDown className="size-3.5" />
          </span>
        </span>
      </button>
      {expanded ? (
        <RunDetail
          id={detailId}
          run={run}
          bot={bot}
          origin={origin}
          now={now}
          retry={retry}
          retryable={retryable}
          onRetry={onRetry}
          onOpen={onOpen}
        />
      ) : null}
    </div>
  );
}

/** Everything about one run that the row leaves out, revealed in place on demand. */
function RunDetail({
  id,
  run,
  bot,
  origin,
  now,
  retry,
  retryable,
  onRetry,
  onOpen,
}: {
  id: string;
  run: RunActivityRow;
  bot: Bot | undefined;
  origin: string;
  now: number;
  retry?: RetryState;
  retryable: boolean;
  onRetry: () => void;
  onOpen: () => void;
}) {
  const { i18n } = useLingui();
  const locale = i18n.locale || "en";
  const normalized = run.error ? normalizeRunError(run.error, translateRunError, locale) : null;
  const showsError =
    normalized &&
    (run.status === "failed" || run.status === "cancelled" || run.status === "waiting_input")
      ? normalized
      : null;
  const usage = run.usage;
  const artifacts = run.artifacts ?? [];
  const active = isActiveRun(run.status);
  const started = formatMoment(run.startedAt ? Date.parse(run.startedAt) : null);
  const completed = run.completedAt ? formatMoment(Date.parse(run.completedAt)) : "";
  const elapsed = active ? runElapsedMs(run, now) : null;
  const duration = runDurationText(run);
  const retryBusy = retry?.state === "pending" || retry?.state === "queued";

  return (
    <div id={id} className="lb-tb-detail">
      <div className="lb-tb-detail-grid">
        <div className="lb-tb-detail-main">
          {showsError ? (
            <div className="lb-tb-errbox">
              <div className="lb-tb-errbox-h">
                <AlertTriangle className="size-3.5" aria-hidden="true" />
                失败原因
              </div>
              <p className="lb-tb-errbox-p">{showsError.summary}</p>
              {showsError.details && showsError.details.trim() !== showsError.summary.trim() ? (
                <details>
                  <summary>原始错误信息</summary>
                  <p className="lb-tb-errbox-raw">{showsError.details}</p>
                </details>
              ) : null}
            </div>
          ) : null}
          <div>
            <div className="lb-tb-field-k">结果摘要</div>
            <p className="lb-tb-field-v">
              {run.summary?.trim() ||
                (active ? "任务还在运行，完成后会显示回复摘要。" : "这次运行没有留下文字摘要。")}
            </p>
          </div>
          {artifacts.length > 0 ? (
            <div>
              <div className="lb-tb-field-k">交付文件 · {artifacts.length}</div>
              <div className="lb-tb-files">
                {artifacts.map((name) => (
                  <span key={name} className="lb-tb-file">
                    <FileText
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span>{name}</span>
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          <div className="lb-tb-detail-acts">
            {retryable ? (
              <button
                type="button"
                onClick={onRetry}
                disabled={retryBusy}
                className="lb-tb-btn is-primary"
              >
                {retryLabel(retry)}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onOpen}
              className={`lb-tb-btn ${retryable ? "" : "is-primary"}`}
            >
              打开会话
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
        <dl className="lb-tb-dl">
          <dt>所属 Bot</dt>
          <dd>
            <span className="lb-tb-dl-bot">
              {bot ? (
                <BotAvatar
                  color={bot.color}
                  avatarSet={bot.avatarSet}
                  identity={bot.id}
                  size={16}
                />
              ) : null}
              <span>{run.botName}</span>
            </span>
          </dd>
          <dt>来源</dt>
          <dd className="is-truncate" title={origin}>
            {origin}
          </dd>
          <dt>开始</dt>
          <dd>{started || "—"}</dd>
          <dt>{active ? "用时" : "结束"}</dt>
          <dd>
            {active
              ? elapsed !== null
                ? `已运行 ${formatElapsed(elapsed)}`
                : "—"
              : completed || "—"}
          </dd>
          {active ? null : (
            <>
              <dt>用时</dt>
              <dd>{duration || "—"}</dd>
            </>
          )}
          <dt>Token</dt>
          <dd>
            {usage && usage.total > 0 ? (
              <>
                {formatTokens(usage.total)} tok
                <span className="lb-tb-dl-sub">
                  输入 {formatTokens(usage.input)} · 输出 {formatTokens(usage.output)}
                  {usage.cacheRead > 0 ? ` · 缓存读取 ${formatTokens(usage.cacheRead)}` : ""}
                </span>
              </>
            ) : (
              "—"
            )}
          </dd>
          <dt>调用</dt>
          <dd>
            {usage && (usage.calls > 0 || usage.toolCalls > 0)
              ? `${usage.calls} 步模型 · ${usage.toolCalls} 次工具`
              : "—"}
          </dd>
        </dl>
      </div>
    </div>
  );
}

type RoutineRowModel = {
  entry: RoutineOverviewEntry;
  time: string;
  sub: string;
  subRun?: boolean;
};

type RoutineSection = {
  key: "today" | "tomorrow" | "later" | "ondemand" | "paused";
  name: string;
  date?: string;
  hint?: string;
  rows: RoutineRowModel[];
};

function RoutinesPanel({
  entries,
  visibleEntries,
  bots,
  botFilter,
  onBotFilter,
  cadenceFilter,
  onCadenceFilter,
  sourceFilter,
  onSourceFilter,
  query,
  onQueryChange,
  bulk,
  bulkSnapshot,
  bulkBusy,
  onRestoreBulk,
  loading,
  error,
  onChanged,
  onRetry,
}: {
  entries: RoutineOverviewEntry[];
  visibleEntries: RoutineOverviewEntry[];
  bots: Bot[];
  botFilter: string | null;
  onBotFilter: (next: string | null) => void;
  cadenceFilter: RoutineCadence | null;
  onCadenceFilter: (next: RoutineCadence | null) => void;
  sourceFilter: RoutineSourceFilter | null;
  onSourceFilter: (next: RoutineSourceFilter | null) => void;
  query: string;
  onQueryChange: (next: string) => void;
  bulk: {
    label: string;
    restore: boolean;
    pause: boolean;
    disabled: boolean;
    title?: string;
    onAction: () => void;
  } | null;
  bulkSnapshot: BulkSnapshot | null;
  bulkBusy: boolean;
  onRestoreBulk: () => void;
  loading: boolean;
  error: unknown;
  onChanged: () => Promise<unknown>;
  onRetry: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const botById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const botNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of entries) if (!map.has(entry.botId)) map.set(entry.botId, entry.botName);
    return map;
  }, [entries]);
  const chipBots = useMemo(() => chipBotsFor(botNames, bots), [botNames, bots]);
  const botCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of entries) map.set(entry.botId, (map.get(entry.botId) ?? 0) + 1);
    return map;
  }, [entries]);

  const sections = useMemo<RoutineSection[]>(() => {
    const ref = new Date(now);
    const todayKey = runDayKey(undefined, ref);
    const tomorrowDate = new Date(ref);
    tomorrowDate.setDate(tomorrowDate.getDate() + 1);
    const tomorrowKey = runDayKey(tomorrowDate.toISOString(), ref);
    const { scheduled: days, unscheduled: rest } = groupRoutinesByNextRun(visibleEntries, ref);
    const today: RoutineRowModel[] = [];
    const tomorrow: RoutineRowModel[] = [];
    const later: RoutineRowModel[] = [];
    for (const day of days) {
      for (const entry of day.entries) {
        const at = entry.nextRunAt;
        const row: RoutineRowModel = {
          entry,
          time: formatClock(at ?? undefined),
          sub: entry.running
            ? "正在运行"
            : at !== null
              ? relativeNext(at, now, todayKey, tomorrowKey)
              : "即将运行",
          subRun: entry.running,
        };
        if (day.key === todayKey) today.push(row);
        else if (day.key === tomorrowKey) tomorrow.push(row);
        else later.push(row);
      }
    }
    const isIdle = (entry: RoutineOverviewEntry) =>
      entry.kind === "idle-review" || entry.schedule.kind === "idle";
    const onDemand: RoutineRowModel[] = rest
      .filter((entry) => isIdle(entry) || entry.enabled)
      .map((entry) => ({
        entry,
        time: isIdle(entry) ? "按需" : "—",
        sub: entry.running
          ? "正在运行"
          : entry.enabled
            ? isIdle(entry)
              ? "不按钟点"
              : "未排期"
            : "已停用",
        subRun: entry.running,
      }));
    const paused: RoutineRowModel[] = rest
      .filter((entry) => !isIdle(entry) && !entry.enabled)
      .map((entry) => ({ entry, time: "—", sub: "已停用" }));

    const list: RoutineSection[] = [];
    if (today.length > 0) {
      list.push({ key: "today", name: "今天", date: dayStamp(ref), rows: today });
    }
    if (tomorrow.length > 0) {
      list.push({ key: "tomorrow", name: "明天", date: dayStamp(tomorrowDate), rows: tomorrow });
    }
    if (later.length > 0) list.push({ key: "later", name: "之后", rows: later });
    if (onDemand.length > 0) {
      list.push({
        key: "ondemand",
        name: "按需 / 闲时",
        hint: "不按钟点，空闲或手动时才跑",
        rows: onDemand,
      });
    }
    if (paused.length > 0) {
      list.push({
        key: "paused",
        name: "已停用",
        hint: "不会自动跑，仍可随时立即运行",
        rows: paused,
      });
    }
    return list;
  }, [visibleEntries, now]);

  if (!localConnected()) {
    return (
      <div className="lb-qt lb-tb">
        <div className="lb-qt-state">
          <span>定时任务清单在桌面端提供</span>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="lb-qt lb-tb">
        <div className="lb-qt-state is-error" role="alert">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span>{errorText(error, "读取定时任务失败")}</span>
          <button type="button" className="lb-qt-btn" onClick={onRetry}>
            重试
          </button>
        </div>
      </div>
    );
  }
  if (loading && entries.length === 0) {
    return (
      <div className="lb-qt lb-tb">
        <div className="lb-qt-state" role="status">
          <span>正在加载定时任务…</span>
        </div>
      </div>
    );
  }

  const enabledCount = entries.filter((entry) => entry.enabled).length;
  const pausedCount = entries.length - enabledCount;
  const visibleEnabled = visibleEntries.filter((entry) => entry.enabled).length;
  const q = query.trim();
  const botFilterName =
    botFilter !== null
      ? (botNames.get(botFilter) ?? botById.get(botFilter)?.name ?? "这个 Bot")
      : "";
  const cadenceCounts = new Map<RoutineCadence, number>();
  for (const entry of entries) {
    const cadence = routineCadence(entry);
    cadenceCounts.set(cadence, (cadenceCounts.get(cadence) ?? 0) + 1);
  }
  const cadenceOptions = ROUTINE_CADENCE_ORDER.filter((cadence) => cadenceCounts.has(cadence)).map(
    (cadence) => ({
      value: cadence,
      label: ROUTINE_CADENCE_LABELS[cadence],
      count: cadenceCounts.get(cadence) ?? 0,
    }),
  );
  const sourceCounts = new Map<RoutineSourceFilter, number>();
  for (const entry of entries) {
    sourceCounts.set(entry.source, (sourceCounts.get(entry.source) ?? 0) + 1);
  }
  const sourceOptions = ROUTINE_SOURCE_ORDER.filter((source) => sourceCounts.has(source)).map(
    (source) => ({
      value: source,
      label: ROUTINE_SOURCE_LABELS[source],
      count: sourceCounts.get(source) ?? 0,
    }),
  );
  const filtersActive = botFilter !== null || cadenceFilter !== null || sourceFilter !== null;
  const filterParts: string[] = [];
  if (botFilter !== null) filterParts.push(`「${botFilterName}」`);
  if (cadenceFilter !== null) filterParts.push(`「${ROUTINE_CADENCE_LABELS[cadenceFilter]}」`);
  if (sourceFilter !== null) filterParts.push(`「${ROUTINE_SOURCE_LABELS[sourceFilter]}」`);
  const resetFilters = () => {
    onBotFilter(null);
    onCadenceFilter(null);
    onSourceFilter(null);
    onQueryChange("");
  };

  return (
    <div className="lb-qt lb-tb">
      <div className="lb-qt-bar">
        <FilterMenu
          label="按 Bot 筛选定时任务"
          allLabel="全部 Bot"
          total={entries.length}
          value={botFilter}
          onChange={onBotFilter}
          options={chipBots.map((chip) => ({
            value: chip.id,
            label: chip.name,
            bot: chip.bot,
            count: botCounts.get(chip.id) ?? 0,
          }))}
        />
        <FilterMenu
          label="按执行频率筛选定时任务"
          allLabel="全部频率"
          total={entries.length}
          value={cadenceFilter}
          onChange={(next) => onCadenceFilter(next as RoutineCadence | null)}
          options={cadenceOptions}
        />
        <FilterMenu
          label="按任务来源筛选定时任务"
          allLabel="全部来源"
          total={entries.length}
          value={sourceFilter}
          onChange={(next) => onSourceFilter(next as RoutineSourceFilter | null)}
          options={sourceOptions}
        />
        <div className="lb-qt-bar-right">
          <label className="lb-qt-search">
            <Search size={13} strokeWidth={1.8} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="搜索定时任务或 Bot"
              aria-label="搜索定时任务或 Bot"
            />
          </label>
          {bulk ? (
            <button
              type="button"
              className={`lb-tb-bulk${bulk.restore ? " is-restore" : ""}`}
              disabled={bulk.disabled}
              title={bulk.title}
              onClick={bulk.onAction}
            >
              {bulk.pause ? (
                <Pause size={13} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Play size={13} strokeWidth={2} aria-hidden="true" />
              )}
              {bulk.label}
            </button>
          ) : null}
        </div>
      </div>

      <div className="lb-qt-status">
        {q ? (
          <>
            <span>
              找到 <b>{visibleEntries.length}</b> 个匹配「{q}」
            </span>
            <button type="button" className="lb-qt-link" onClick={() => onQueryChange("")}>
              清除搜索
            </button>
          </>
        ) : filtersActive ? (
          <>
            <span>
              只看{filterParts.join("")} · 启用 <b>{visibleEnabled}</b> · 停用{" "}
              <b>{visibleEntries.length - visibleEnabled}</b>
            </span>
            <button type="button" className="lb-qt-link" onClick={resetFilters}>
              看全部
            </button>
          </>
        ) : (
          <span>
            启用 <b>{enabledCount}</b>
            <span className="lb-qt-sep" aria-hidden="true">
              {" · "}
            </span>
            停用 <b>{pausedCount}</b>
          </span>
        )}
      </div>

      {bulkSnapshot ? (
        <div className="lb-tb-pausebanner" role="status">
          <span className="lb-tb-pb-txt">
            已暂停{bulkSnapshot.title === "全部" ? "全部 " : `${bulkSnapshot.title} `}
            <b>{bulkSnapshot.ids.length}</b> 个定时任务，期间不会自动运行。
          </span>
          <span className="lb-tb-pb-act">
            <button
              type="button"
              className="lb-tb-pb-btn"
              disabled={bulkBusy}
              onClick={onRestoreBulk}
            >
              恢复原样
            </button>
          </span>
        </div>
      ) : null}

      {entries.length === 0 ? (
        <div className="lb-qt-hero">
          <div className="lb-qt-hero-ring" aria-hidden="true">
            <Clock size={17} strokeWidth={1.8} />
          </div>
          <h3>还没有定时任务</h3>
          <p>在聊天里跟 Bot 说「每天 9 点帮我…」，建好的例行任务会按时间排在这里。</p>
        </div>
      ) : visibleEntries.length === 0 ? (
        <div className="lb-qt-hero" role="status">
          <div className="lb-qt-hero-ring" aria-hidden="true">
            <Search size={17} strokeWidth={1.8} />
          </div>
          <h3>没有找到匹配的定时任务</h3>
          <p>
            {q
              ? `没有匹配「${q}」的定时任务，换个词试试，或清空搜索。`
              : "这个筛选下没有定时任务。"}
          </p>
          <div className="lb-qt-hero-acts">
            {q ? (
              <button type="button" className="lb-qt-btn" onClick={() => onQueryChange("")}>
                清除搜索
              </button>
            ) : null}
            {filtersActive ? (
              <button type="button" className="lb-qt-btn" onClick={resetFilters}>
                看全部
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {sections.map((section, index) => (
            <section key={section.key} aria-label={section.name}>
              <div className={`lb-tb-day ${index === 0 ? "is-first" : ""}`}>
                <span className="lb-tb-day-name">{section.name}</span>
                {section.date ? <span className="lb-tb-day-date">{section.date}</span> : null}
                {section.hint ? <span className="lb-tb-day-hint">{section.hint}</span> : null}
                <span className="lb-tb-day-line" aria-hidden="true" />
                <span className="lb-tb-day-count">{section.rows.length} 个</span>
              </div>
              {section.key === "today" ? (
                <div className="lb-tb-now" aria-hidden="true">
                  <span className="lb-tb-now-t">现在 {formatClock(now)}</span>
                  <span className="lb-tb-now-dot" />
                  <span className="lb-tb-now-ln" />
                </div>
              ) : null}
              <div className={`lb-tb-rows ${section.rows.length > 1 ? "is-multi" : ""}`}>
                {section.rows.map((row) => (
                  <TimelineEntry
                    key={row.entry.id}
                    entry={row.entry}
                    bot={botById.get(row.entry.botId)}
                    time={row.time}
                    sub={row.sub}
                    subRun={row.subRun}
                    onChanged={onChanged}
                  />
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

function TimelineEntry({
  entry,
  bot,
  time,
  sub,
  subRun,
  onChanged,
}: {
  entry: RoutineOverviewEntry;
  bot: Bot | undefined;
  time: string;
  sub: string;
  subRun?: boolean;
  onChanged: () => Promise<unknown>;
}) {
  const idle = entry.kind === "idle-review" || entry.schedule.kind === "idle";
  const node = !entry.enabled
    ? "is-off"
    : entry.running
      ? "is-run"
      : entry.last?.outcome === "failed"
        ? "is-fail"
        : idle
          ? "is-idle"
          : "is-on";
  return (
    <div className={`lb-tb-tl ${entry.enabled ? "" : "is-off"}`} data-testid="task-board-routine">
      <div className="lb-tb-tl-time">
        <div className="t">{time}</div>
        <div className={`t-sub ${subRun ? "is-run" : ""}`} title={sub}>
          {sub}
        </div>
      </div>
      <div className="lb-tb-tl-node" aria-hidden="true">
        <span className={`lb-tb-node ${node}`} />
      </div>
      <RoutineRow entry={entry} bot={bot} onChanged={onChanged} />
    </div>
  );
}

function RoutineRow({
  entry,
  bot,
  onChanged,
}: {
  entry: RoutineOverviewEntry;
  bot: Bot | undefined;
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
    <div className="lb-tb-r-cell">
      <div className="lb-tb-r-main">
        <div className="lb-tb-r-info">
          <div className="lb-tb-r-title">
            <span className="lb-tb-r-name">{entry.name}</span>
            {entry.source === "system" ? <span className="lb-tb-r-sys">系统</span> : null}
            {entry.running ? (
              <span className="lb-tb-r-live">
                <i aria-hidden="true" />
                运行中
              </span>
            ) : null}
          </div>
          <div className="lb-tb-r-meta">
            {bot ? (
              <span className="lb-tb-r-av" aria-hidden="true">
                <BotAvatar
                  color={bot.color}
                  avatarSet={bot.avatarSet}
                  identity={bot.id}
                  size={16}
                />
              </span>
            ) : null}
            <span className="lb-tb-r-who">{entry.botName}</span>
            <span className="lb-tb-r-sep" aria-hidden="true">
              ·
            </span>
            <span className="lb-tb-r-cad" title={`${cadence}${reason}`}>
              {cadence}
              {reason}
            </span>
          </div>
        </div>
        <div
          className={`lb-tb-r-last ${last.tone === "error" ? "is-bad" : ""}`}
          title={last.title ?? last.text}
        >
          <span className="lb-tb-r-ldot" aria-hidden="true" />
          <span className="lb-tb-r-last-t">{last.text}</span>
        </div>
        <div className="lb-tb-r-acts">
          <button
            type="button"
            onClick={() => void runNow()}
            disabled={busy || entry.running}
            className="lb-tb-mini"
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
      {(error ?? note) ? (
        <p role={error ? "alert" : "status"} className={`lb-tb-msg ${error ? "is-error" : ""}`}>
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
