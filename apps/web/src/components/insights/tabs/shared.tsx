import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { InsightsSource } from "../../../../../../packages/workbench/src/contracts";
import { dayWindow, formatDuration } from "../../../lib/insights-format";
import { localConnected, localInsights } from "../../../lib/local-workbench";
import { BoardSkeleton, TabError } from "../board";

export type BoardTabKey = "overview" | "tasks" | "tokens" | "tools" | "abilities";

export const BOARD_TABS: { key: BoardTabKey; label: string }[] = [
  { key: "overview", label: "总览" },
  { key: "tasks", label: "任务与效率" },
  { key: "tokens", label: "Token 与费用" },
  { key: "tools", label: "工具使用" },
  { key: "abilities", label: "共享能力" },
];

export type TabContext = {
  from: number;
  to: number;
  botId: string | null;
  source: InsightsSource;
  compare: boolean;
  day: string | null;
  now: number;
  /** Tool search carried from the abilities tab into the tools tab. */
  toolQuery: string | null;
  updateParams: (patch: Record<string, string | null>, options?: { replace?: boolean }) => void;
  openBot: (botId: string) => void;
  openRoutine: (routineId: string) => void;
  openTab: (tab: BoardTabKey) => void;
};

export function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (message.includes("Invalid insights range"))
    return "时间范围无效：开始日期不能晚于结束日期，且最长支持 366 天。";
  if (message.includes("Invalid insights day")) return "日期筛选无效，请重新选择日期。";
  if (message.includes("本机服务未连接")) return "本机服务未连接，请稍后重试。";
  return "数据加载失败，请稍后重试。";
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("not found");
}

/** Shared query string for the board endpoints. */
export function insightsParams(
  from: number,
  to: number,
  botId: string | null,
  source: InsightsSource,
  extra: Record<string, string | null> = {},
): string {
  const params = new URLSearchParams({ from: String(from), to: String(to) });
  if (botId) params.set("botId", botId);
  if (source !== "all") params.set("source", source);
  for (const [key, value] of Object.entries(extra)) {
    if (value !== null && value !== "") params.set(key, value);
  }
  return params.toString();
}

export function summaryQueryKey(
  from: number,
  to: number,
  botId: string | null,
  source: InsightsSource,
  day: string | null,
): unknown[] {
  return ["insights", "summary", from, to, botId ?? "", source, day ?? ""];
}

export type QueryState = {
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => unknown;
};

export function useInsightsData<T>(key: unknown[], path: string, enabled = true) {
  return useQuery<T>({
    queryKey: key,
    queryFn: () => localInsights<T>(path),
    enabled: enabled && localConnected(),
    retry: false,
    placeholderData: keepPreviousData,
  });
}

/** First-load skeleton, error with retry, or the tab content with a thin refresh bar. */
export function TabState({ query, children }: { query: QueryState; children: ReactNode }) {
  if (query.isPending) return <BoardSkeleton />;
  if (query.isError) {
    return <TabError message={friendlyError(query.error)} onRetry={() => void query.refetch()} />;
  }
  return (
    <div className="relative space-y-4">
      {query.isFetching ? (
        <div className="board-progress-track absolute -top-2 right-0 left-0 z-10">
          <div className="board-progress-bar" />
        </div>
      ) : null}
      {children}
    </div>
  );
}

/** Label/value cell that stacks its label on narrow screens and hides it on wide rows. */
export function MetricCell({
  label,
  value,
  className = "",
}: {
  label: string;
  value: ReactNode;
  className?: string;
}) {
  return (
    <span className={`min-w-0 ${className}`}>
      <span className="block text-[10px] leading-4 text-faint-foreground lg:hidden">{label}</span>
      <span className="block truncate tabular-nums">{value}</span>
    </span>
  );
}

export function MiniStats({
  items,
}: {
  items: { key: string; label: string; value: ReactNode; sub?: ReactNode }[];
}) {
  return (
    <div
      className="grid gap-2.5"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(132px, 1fr))" }}
    >
      {items.map((item) => (
        <div
          key={item.key}
          className="min-w-0 rounded-xl border border-border p-3"
          style={{ background: "var(--board-control-bg)" }}
        >
          <div className="truncate text-[11px] leading-4 text-muted-foreground">{item.label}</div>
          <div className="mt-1 truncate text-lg leading-6 font-semibold tracking-tight tabular-nums">
            {item.value}
          </div>
          {item.sub ? (
            <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{item.sub}</div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** Click a calendar day: focus it inside the range, or switch the range to that day. */
export function focusDay(
  ctx: Pick<TabContext, "from" | "to" | "day" | "updateParams">,
  day: string,
): void {
  if (ctx.day === day) {
    ctx.updateParams({ day: null });
    return;
  }
  const bounds = dayWindow(day);
  if (bounds && bounds.from >= ctx.from && bounds.to <= ctx.to) {
    ctx.updateParams({ day });
    return;
  }
  ctx.updateParams({ range: "custom", cfrom: day, cto: day, day });
}

/** Compact duration for chart axes (ms → ms / s / m). */
export function formatAxisDuration(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}分`;
  if (ms >= 1000) return `${Math.round(ms / 1000)}s`;
  return formatDuration(ms);
}

export function selectSort<T extends string>(
  label: string,
  value: T,
  options: { key: T; label: string }[],
  onChange: (value: T) => void,
) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
      className="board-select"
    >
      {options.map((option) => (
        <option key={option.key} value={option.key}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
