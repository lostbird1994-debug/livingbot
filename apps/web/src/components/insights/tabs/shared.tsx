import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type {
  InsightsSource,
} from "../../../../../../packages/workbench/src/contracts";
import {
  dayWindow,
  formatDuration,
  type InsightsRangeKey,
} from "../../../lib/insights-format";
import { localConnected, localInsights } from "../../../lib/local-workbench";
import { BoardSkeleton, TabError } from "../board";

export type BoardTabKey = "overview" | "tasks" | "tokens" | "tools" | "abilities";

export function boardTabs(): { key: BoardTabKey; label: string }[] {
  return [
    { key: "overview", label: t`Overview` },
    { key: "tasks", label: t`Tasks & efficiency` },
    { key: "tokens", label: t`Token & cost` },
    { key: "tools", label: t`Tool usage` },
    { key: "abilities", label: t`Shared abilities` },
  ];
}

export type TabContext = {
  from: number;
  to: number;
  /** Earlier start for daily trend charts so they keep at least 7 days; null when not needed. */
  trendFrom: number | null;
  botId: string | null;
  source: InsightsSource;
  compare: boolean;
  /** Human-readable date span of the previous period this range compares against. */
  compareLabel: string;
  day: string | null;
  now: number;
  /** Tool search carried from the abilities tab into the tools tab. */
  toolQuery: string | null;
  updateParams: (patch: Record<string, string | null>, options?: { replace?: boolean }) => void;
  setRange: (key: InsightsRangeKey) => void;
  resetFilters: () => void;
  openBot: (botId: string) => void;
  openRoutine: (routineId: string) => void;
  openTab: (tab: BoardTabKey) => void;
};

export function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (message.includes("Invalid insights range"))
    return t`Invalid time range: the start date can't be after the end date, and the range can be at most 366 days.`;
  if (message.includes("Invalid insights day")) return t`Invalid date filter. Pick the date again.`;
  if (message.includes("本机服务未连接")) return t`Local service isn't connected. Try again shortly.`;
  return t`Couldn't load data. Try again shortly.`;
}

/** Raw error text kept behind a disclosure so a screenshot or log line can be shared. */
export function errorDetail(error: unknown): string | undefined {
  if (!error) return undefined;
  const message = error instanceof Error ? error.message : String(error);
  return message.trim() || undefined;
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
  trendFrom: number | null = null,
): unknown[] {
  return ["insights", "summary", from, to, botId ?? "", source, day ?? "", trendFrom ?? 0];
}

/** Extra query params shared by endpoints that render a 7-day-minimum trend chart. */
export function trendParams(trendFrom: number | null): { trendFrom: string | null } {
  return { trendFrom: trendFrom === null ? null : String(trendFrom) };
}

/**
 * A daily point counts as "inside the selected range" when its whole calendar
 * day sits inside the range window; padded trend days outside it are dimmed.
 */
export function pointInRange(point: { from: number; to: number }, from: number, to: number) {
  return point.from >= from && point.to <= to;
}

/**
 * Index band of the points that sit inside the selected range, for shading a
 * LineChart. Null when everything (or nothing) is inside, so no band is needed.
 */
export function focusRangeOf(
  points: { from: number; to: number }[],
  from: number,
  to: number,
): { from: number; to: number } | null {
  const inside = points
    .map((point, index) => (pointInRange(point, from, to) ? index : -1))
    .filter((index) => index >= 0);
  if (!inside.length || inside.length === points.length) return null;
  return { from: inside[0]!, to: inside[inside.length - 1]! };
}

export type QueryState = {
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  isPlaceholderData?: boolean;
  error: unknown;
  refetch: () => unknown;
};

/** Live boards poll the local service so "实时" stays honest. */
export const BOARD_REFRESH_MS = 30_000;

export function useInsightsData<T>(key: unknown[], path: string, enabled = true) {
  return useQuery<T>({
    queryKey: key,
    queryFn: () => localInsights<T>(path),
    enabled: enabled && localConnected(),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: BOARD_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

/** First-load skeleton, error with retry, or the tab content with a thin refresh bar. */
export function TabState({ query, children }: { query: QueryState; children: ReactNode }) {
  const { t } = useLingui();
  if (query.isPending) return <BoardSkeleton />;
  if (query.isError) {
    return (
      <TabError
        message={friendlyError(query.error)}
        detail={errorDetail(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const stale = query.isFetching && Boolean(query.isPlaceholderData);
  return (
    <div className="relative space-y-2" aria-busy={query.isFetching}>
      {query.isFetching ? (
        <>
          <div className="board-progress-track absolute -top-2 right-0 left-0 z-10">
            <div className="board-progress-bar" />
          </div>
          <span role="status" className="sr-only">
            {t`Updating data…`}
          </span>
        </>
      ) : null}
      <div
        style={{
          opacity: stale ? 0.5 : 1,
          transition: "opacity 140ms ease",
        }}
      >
        {children}
      </div>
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
      <span className="block text-[11px] leading-4 text-muted-foreground lg:hidden">{label}</span>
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

/**
 * Click a calendar day: focus it inside the current range. A day outside the
 * range does NOT silently rewrite the range (a 12px cell must not change the
 * top-level filter); callers tell the user and offer an explicit button instead.
 */
export function focusDay(
  ctx: Pick<TabContext, "from" | "to" | "day" | "updateParams">,
  day: string,
): "focused" | "cleared" | "outside" {
  if (ctx.day === day) {
    ctx.updateParams({ day: null });
    return "cleared";
  }
  const bounds = dayWindow(day);
  if (bounds && bounds.from >= ctx.from && bounds.to <= ctx.to) {
    ctx.updateParams({ day });
    return "focused";
  }
  return "outside";
}

/** Compact duration for chart axes (ms → ms / s / m). */
export function formatAxisDuration(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  if (ms >= 60_000) return t`${(ms / 60_000).toFixed(1)}m`;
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
