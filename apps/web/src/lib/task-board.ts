import type {
  RoutineOverviewEntry,
  RoutineOverviewSchedule,
  RunActivityRow,
} from "@livingbot/contracts";
import type { CronLabels } from "@livingbot/core";
import { formatCron } from "@livingbot/core";

export type RunBucket = "running" | "waiting" | "failed" | "done";

/** Cache key of the local routines overview shared by the task board and the header popover. */
export const ROUTINES_KEY = ["local-task-routines"] as const;

export type RunBoardStatus = {
  bucket: RunBucket;
  label: string;
  /** Text color for the status word. */
  tone: string;
  /** Background class of the row's left rule. */
  bar: string;
};

/** Maps fine-grained run statuses to the four states the board filters by. */
export function runBoardStatus(status: RunActivityRow["status"]): RunBoardStatus {
  switch (status) {
    case "queued":
      return {
        bucket: "running",
        label: "排队中",
        tone: "text-status-working",
        bar: "bg-status-working",
      };
    case "leased":
      return {
        bucket: "running",
        label: "启动中",
        tone: "text-status-working",
        bar: "bg-status-working",
      };
    case "running":
      return {
        bucket: "running",
        label: "运行中",
        tone: "text-status-working",
        bar: "bg-status-working",
      };
    case "waiting_input":
    case "waiting_takeover":
      return {
        bucket: "waiting",
        label: "等待你处理",
        tone: "text-warning",
        bar: "bg-warning",
      };
    case "failed":
      return {
        bucket: "failed",
        label: "失败",
        tone: "text-destructive",
        bar: "bg-destructive",
      };
    case "completed":
      return {
        bucket: "done",
        label: "完成",
        tone: "text-success",
        bar: "bg-success",
      };
    case "cancelled":
      return {
        bucket: "done",
        label: "已取消",
        tone: "text-muted-foreground",
        bar: "bg-border",
      };
    default:
      return {
        bucket: "done",
        label: status,
        tone: "text-muted-foreground",
        bar: "bg-border",
      };
  }
}

export function isActiveRun(status: RunActivityRow["status"]): boolean {
  return status === "queued" || status === "leased" || status === "running";
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Local wall-clock time, `HH:mm`. */
export function formatClock(at: number | string | null | undefined): string {
  if (at === null || at === undefined) return "";
  const date = typeof at === "number" ? new Date(at) : new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Local wall-clock time with seconds, `HH:mm:ss`, for "last updated" stamps. */
export function formatClockSeconds(at: number | null | undefined): string {
  if (at === null || at === undefined || !Number.isFinite(at)) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Live elapsed time while a run is going, `m:ss` (or `h:mm:ss` past an hour). */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

/** How long a finished run took, `38s`, `2m05s`, `1h02m`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${pad(seconds % 60)}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${pad(minutes % 60)}m`;
}

/** Token counts in the compact form the board shows, e.g. `12.4k`. */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) {
    const value = (tokens / 1000).toFixed(1);
    return `${value.endsWith(".0") ? value.slice(0, -2) : value}k`;
  }
  const value = (tokens / 1_000_000).toFixed(1);
  return `${value.endsWith(".0") ? value.slice(0, -2) : value}M`;
}

/** Clock time when a run ended; while it is still going, the moment it started. */
export function runEndClock(
  run: Pick<RunActivityRow, "status" | "startedAt" | "completedAt">,
): string {
  if (!isActiveRun(run.status) && run.completedAt) return formatClock(run.completedAt);
  return formatClock(run.startedAt ?? run.completedAt);
}

/** How long a finished run took, e.g. `2m05s`; empty while it is still going or unknown. */
export function runDurationText(
  run: Pick<RunActivityRow, "status" | "startedAt" | "completedAt">,
): string {
  if (isActiveRun(run.status) || !run.startedAt || !run.completedAt) return "";
  const startedAt = Date.parse(run.startedAt);
  const completedAt = Date.parse(run.completedAt);
  if (!Number.isFinite(startedAt) || !Number.isFinite(completedAt) || completedAt < startedAt) {
    return "";
  }
  return formatDuration(completedAt - startedAt);
}

/**
 * Hover hint for a run row: when it ran and how the total tokens break down.
 * Total counts cached prompt tokens too, so input + output alone can be far smaller.
 */
export function runTimeHint(
  run: Pick<RunActivityRow, "status" | "startedAt" | "completedAt" | "usage">,
): string {
  const active = isActiveRun(run.status);
  const startedAt = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const completedAt = run.completedAt ? Date.parse(run.completedAt) : Number.NaN;
  const lines: string[] = [];
  if (Number.isFinite(startedAt) && Number.isFinite(completedAt) && completedAt >= startedAt) {
    lines.push(
      `${formatClock(startedAt)} 开始 · ${formatClock(completedAt)} 结束 · 用时 ${formatDuration(completedAt - startedAt)}`,
    );
  } else if (Number.isFinite(startedAt)) {
    lines.push(`${formatClock(startedAt)} ${active ? "开始，进行中" : "开始"}`);
  }
  const usage = run.usage;
  if (usage && usage.total > 0) {
    const parts = [`输入 ${formatTokens(usage.input)}`];
    if (usage.cacheRead > 0) parts.push(`缓存读取 ${formatTokens(usage.cacheRead)}`);
    if (usage.cacheWrite > 0) parts.push(`缓存写入 ${formatTokens(usage.cacheWrite)}`);
    parts.push(`输出 ${formatTokens(usage.output)}`);
    lines.push(`${parts.join(" + ")} = 合计 ${formatTokens(usage.total)} tok`);
  }
  return lines.join("\n");
}

/** Day key in the viewer's local timezone, `YYYY-MM-DD`. */
export function runDayKey(iso: string | undefined, fallback = new Date()): string {
  const date = iso ? new Date(iso) : fallback;
  const valid = Number.isNaN(date.getTime()) ? fallback : date;
  return `${valid.getFullYear()}-${pad(valid.getMonth() + 1)}-${pad(valid.getDate())}`;
}

function dayKeyOf(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `今天`, `昨天`, or `M月D日` (with the year when it differs from the current one). */
export function runDayLabel(key: string, now = new Date()): string {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (key === dayKeyOf(today)) return "今天";
  if (key === dayKeyOf(yesterday)) return "昨天";
  const [year, month, day] = key.split("-").map(Number);
  if (!year || !month || !day) return key;
  return year === today.getFullYear()
    ? `${month}月${day}日`
    : `${year}年${month}月${day}日`;
}

export type RunDayGroup = { key: string; label: string; runs: RunActivityRow[] };

/** Groups runs by the day they started (or finished, when start is missing), newest day first. */
export function groupRunsByDay(runs: RunActivityRow[], now = new Date()): RunDayGroup[] {
  const groups = new Map<string, RunActivityRow[]>();
  for (const run of runs) {
    const key = runDayKey(run.startedAt ?? run.completedAt ?? run.updatedAt);
    const list = groups.get(key) ?? [];
    list.push(run);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([key, list]) => ({
      key,
      label: runDayLabel(key, now),
      runs: list.sort(compareRunsInDay),
    }));
}

/** Active work first, then newest first, so what still needs attention stays on top. */
export function compareRunsInDay(a: RunActivityRow, b: RunActivityRow): number {
  const activeA = isActiveRun(a.status) || runBoardStatus(a.status).bucket === "waiting" ? 1 : 0;
  const activeB = isActiveRun(b.status) || runBoardStatus(b.status).bucket === "waiting" ? 1 : 0;
  if (activeA !== activeB) return activeB - activeA;
  const timeA = Date.parse(a.completedAt ?? a.updatedAt) || 0;
  const timeB = Date.parse(b.completedAt ?? b.updatedAt) || 0;
  return timeB - timeA;
}

/** Whether the run has a whole-second elapsed timer to show. */
export function runElapsedMs(run: Pick<RunActivityRow, "startedAt">, now: number): number | null {
  if (!run.startedAt) return null;
  const startedAt = Date.parse(run.startedAt);
  if (!Number.isFinite(startedAt)) return null;
  return Math.max(0, now - startedAt);
}

/**
 * A moment relative to today in local time: `今天 18:00`, `昨天 14:30`, `明天 09:00`,
 * `3月8日 10:00`, or with the year when it differs from the current one.
 */
export function formatMoment(at: number | null | undefined, now = new Date()): string {
  if (at === null || at === undefined || !Number.isFinite(at)) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const startOfDay = (value: Date) => {
    const copy = new Date(value);
    copy.setHours(0, 0, 0, 0);
    return copy.getTime();
  };
  const dayDiff = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
  const clock = formatClock(at);
  if (dayDiff === 0) return `今天 ${clock}`;
  if (dayDiff === -1) return `昨天 ${clock}`;
  if (dayDiff === 1) return `明天 ${clock}`;
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return date.getFullYear() === now.getFullYear()
    ? `${month}月${day}日 ${clock}`
    : `${date.getFullYear()}年${month}月${day}日 ${clock}`;
}

function formatEvery(everyMs: number): string {
  if (everyMs < 60_000) return `每 ${Math.max(1, Math.round(everyMs / 1000))} 秒`;
  const minutes = everyMs / 60_000;
  if (minutes < 60) return `每 ${Math.round(minutes)} 分钟`;
  const hours = everyMs / 3_600_000;
  if (hours < 24) {
    return Number.isInteger(hours) ? `每 ${hours} 小时` : `每 ${hours.toFixed(1)} 小时`;
  }
  const days = hours / 24;
  return Number.isInteger(days) ? `每 ${days} 天` : `每 ${days.toFixed(1)} 天`;
}

/** One-line cadence for a routine row. */
export function scheduleText(
  schedule: RoutineOverviewSchedule,
  labels: CronLabels,
  now = new Date(),
): string {
  switch (schedule.kind) {
    case "cron":
      return formatCron(schedule.expr, labels);
    case "at": {
      const at = Date.parse(schedule.at);
      return Number.isFinite(at) ? `单次 · ${formatMoment(at, now)}` : "单次";
    }
    case "every":
      return formatEvery(schedule.everyMs);
    case "idle":
      return `空闲 ${schedule.idleThresholdMinutes} 分钟后 · 间隔至少 ${schedule.minGapHours} 小时`;
  }
}

/** `38s`, `2m05s`, or empty when either end is missing or the range is nonsensical. */
export function outcomeDuration(startedAt: number | null, completedAt: number | null): string {
  if (startedAt === null || completedAt === null) return "";
  if (!Number.isFinite(startedAt) || !Number.isFinite(completedAt) || completedAt < startedAt) {
    return "";
  }
  return formatDuration(completedAt - startedAt);
}

export type RoutineDayGroup<T = RoutineOverviewEntry> = {
  key: string;
  label: string;
  entries: T[];
};

/** What ordering a routine timeline needs, shared by the task board and the @ picker. */
export type RoutineOrderEntry = {
  enabled: boolean;
  nextRunAt: number | null;
  botName?: string;
  name: string;
  running?: boolean;
};

/**
 * Orders routines for the timeline: enabled routines with a known next run first, grouped by
 * the local day they will next run, then routines that are idle-only, unscheduled or disabled.
 */
export function groupRoutinesByNextRun<T extends RoutineOrderEntry>(
  entries: T[],
  now = new Date(),
): { scheduled: RoutineDayGroup<T>[]; unscheduled: T[] } {
  const scheduled: T[] = [];
  const unscheduled: T[] = [];
  for (const entry of entries) {
    if (entry.enabled && entry.nextRunAt !== null) scheduled.push(entry);
    else unscheduled.push(entry);
  }
  const byTimeThenName = (a: T, b: T) =>
    (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0) ||
    (a.botName ?? "").localeCompare(b.botName ?? "") ||
    a.name.localeCompare(b.name);
  scheduled.sort(byTimeThenName);
  unscheduled.sort((a, b) => {
    return (
      Number(Boolean(b.running)) - Number(Boolean(a.running)) ||
      Number(b.enabled) - Number(a.enabled) ||
      (a.botName ?? "").localeCompare(b.botName ?? "") ||
      a.name.localeCompare(b.name)
    );
  });
  const groups = new Map<string, T[]>();
  for (const entry of scheduled) {
    const key = runDayKey(new Date(entry.nextRunAt!).toISOString());
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }
  return {
    scheduled: [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, list]) => ({ key, label: runDayLabel(key, now), entries: list })),
    unscheduled,
  };
}
