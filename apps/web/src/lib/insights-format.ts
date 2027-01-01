import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type {
  InsightsSource,
  InsightsTokenSummary,
} from "../../../../packages/workbench/src/contracts";

export type InsightsRangeKey = "today" | "yesterday" | "3d" | "7d" | "30d" | "custom";

export const DAY_MS = 24 * 60 * 60_000;
/** Same cap the workbench API enforces, so the board never asks for a range it will reject. */
export const MAX_INSIGHTS_RANGE_MS = 366 * DAY_MS;
/** Daily trend charts always keep at least this many calendar days, even on 1–3 day ranges. */
export const TREND_WINDOW_DAYS = 7;

export function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function addLocalDays(timestamp: number, days: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/** Local-midnight aligned range for the board's quick picks, or the picked calendar days. */
export function resolveInsightsRange(
  key: InsightsRangeKey,
  customFrom: string,
  customTo: string,
  now: number,
): { from: number; to: number } {
  const today = startOfLocalDay(now);
  const tomorrow = startOfLocalDay(today + DAY_MS * 1.5);
  if (key === "today") return { from: today, to: tomorrow };
  if (key === "yesterday") return { from: addLocalDays(today, -1), to: today };
  if (key === "3d") return { from: addLocalDays(today, -2), to: tomorrow };
  if (key === "30d") return { from: addLocalDays(today, -29), to: tomorrow };
  if (key === "custom") {
    const from = parseDayInput(customFrom);
    const toStart = parseDayInput(customTo);
    if (from !== null && toStart !== null && toStart >= from) {
      const to = addLocalDays(toStart, 1);
      if (to - from <= MAX_INSIGHTS_RANGE_MS) return { from, to };
    }
  }
  return { from: addLocalDays(today, -(TREND_WINDOW_DAYS - 1)), to: tomorrow };
}

/**
 * Start of the padded trend window for daily charts: the selected range end
 * pulled back to cover at least 7 calendar days. Null when the range already
 * spans a week, so the API needs no extra parameter.
 */
export function trendWindowStart(from: number, to: number): number | null {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  const earliest = addLocalDays(startOfLocalDay(to - 1), -(TREND_WINDOW_DAYS - 1));
  return earliest < from ? earliest : null;
}

/** Explains why a custom date pair cannot be queried; null when it is usable. */
export function customRangeNotice(customFrom: string, customTo: string): string | null {
  const from = parseDayInput(customFrom);
  const toStart = parseDayInput(customTo);
  if (from === null || toStart === null) return null;
  if (toStart < from) return t`Start date can't be after end date.`;
  const toDate = new Date(toStart);
  const to = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate() + 1).getTime();
  if (to - from > MAX_INSIGHTS_RANGE_MS) return t`Range can be at most 366 days.`;
  return null;
}

/** Validation for the custom-range draft: blocks Apply until both dates are valid. */
export function customDraftNotice(customFrom: string, customTo: string): string | null {
  if (!customFrom || !customTo) return t`Pick a start and end date.`;
  if (parseDayInput(customFrom) === null || parseDayInput(customTo) === null)
    return t`Invalid date format. Pick the dates again.`;
  return customRangeNotice(customFrom, customTo);
}

function parseDayInput(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return null;
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  )
    return null;
  return date.getTime();
}

export function formatDayInput(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) {
    const totalSeconds = Math.round(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return seconds ? t`${minutes}m ${seconds}s` : t`${minutes}m`;
  }
  const totalMinutes = Math.round(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? t`${hours}h ${minutes}m` : t`${hours}h`;
}

export function formatPercent(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  const value = rate * 100;
  return `${Number.isInteger(Math.round(value * 10) / 10) ? value.toFixed(0) : value.toFixed(1)}%`;
}

export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if ((i18n.locale || "en") === "zh-CN") {
    if (tokens >= 100_000_000) return `${(tokens / 100_000_000).toFixed(1)} 亿`;
    if (tokens >= 10_000) return `${(tokens / 10_000).toFixed(1)} 万`;
    return Math.round(tokens).toLocaleString("zh-CN");
  }
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(1)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return Math.round(tokens).toLocaleString("en-US");
}

export function formatCost(summary: InsightsTokenSummary): string {
  if (summary.total === 0 && summary.calls === 0) return "—";
  if (!summary.priced) return t`Unpriced`;
  return `¥${summary.cost.toFixed(2)}`;
}

/** Neutral change caption; direction is shown with an arrow, not a judgement colour. */
export function deltaCaption(
  current: number | null,
  previous: number | null,
  unit: "ratio" | "value" = "value",
): string {
  if (current === null || previous === null) return t`vs previous —`;
  if (unit === "ratio") {
    const diff = (current - previous) * 100;
    if (Math.abs(diff) < 0.05) return t`flat vs previous`;
    const arrow = diff > 0 ? "↑" : "↓";
    const amount = Math.abs(diff).toFixed(1);
    return t`vs previous ${arrow} ${amount}pp`;
  }
  if (previous <= 0) return current > 0 ? t`new vs previous` : t`flat vs previous`;
  const change = ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.5) return t`flat vs previous`;
  const arrow = change > 0 ? "↑" : "↓";
  const amount = Math.abs(change).toFixed(0);
  return t`vs previous ${arrow} ${amount}%`;
}

export function formatDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hour}:${minute}`;
}

/** Clock with seconds, for the live "更新于" label and refresh confirmation. */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  const second = String(date.getSeconds()).padStart(2, "0");
  return `${hour}:${minute}:${second}`;
}

export function outcomeLabel(outcome: string): string {
  if (outcome === "completed") return t`Completed`;
  if (outcome === "failed") return t`Failed`;
  if (outcome === "cancelled") return t`Cancelled`;
  if (outcome === "interrupted") return t`Interrupted`;
  return t`Running`;
}

export function sourceLabel(source: InsightsSource | "chat" | "routine" | "delegation"): string {
  if (source === "chat") return t`Chat`;
  if (source === "routine") return t`Scheduled tasks`;
  if (source === "delegation") return t`Delegation`;
  return t`All sources`;
}

export function feedbackReasonLabel(reason: string): string {
  if (reason === "misunderstood_question") return t`Misunderstood my question`;
  if (reason === "wrong_context") return t`Wrong context`;
  if (reason === "vague_answer") return t`Vague or unspecific answer`;
  if (reason === "unprofessional") return t`Unprofessional answer`;
  if (reason === "too_slow") return t`Too slow`;
  if (reason === "repeated_mistake") return t`Repeated mistakes`;
  if (reason === "forgot") return t`Forgot what was said before`;
  if (reason === "code_error") return t`Code has an error`;
  if (reason === "code_format") return t`Code formatting issue`;
  if (reason === "other") return t`Other reason`;
  return reason;
}

export function shortDay(day: string): string {
  // YYYY-MM-DD → MM-DD
  return day.slice(5);
}

/** Quantiles (P50/P90) need enough samples before they mean anything. */
export const MIN_SAMPLES = 3;

export function formatSampleDuration(
  samples: number,
  ms: number | null | undefined,
  empty = "—",
): string {
  if (!samples) return empty;
  if (samples < MIN_SAMPLES) return t`Not enough samples`;
  return formatDuration(ms);
}

export function formatInteger(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString(i18n.locale || "en");
}

/** Neutral change caption for a percent metric (percentage points). */
export function formatSignedPercent(
  current: number | null | undefined,
  previous: number | null | undefined,
): string {
  if (current === null || current === undefined || previous === null || previous === undefined)
    return "—";
  if (previous <= 0) return current > 0 ? t`Added` : "—";
  const change = ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.5) return t`Flat`;
  return `${change > 0 ? "↑" : "↓"} ${Math.abs(change).toFixed(0)}%`;
}

/** Ratio change (current - previous) / previous, or null when it cannot be computed. */
export function changeRatio(
  current: number | null | undefined,
  previous: number | null | undefined,
): number | null {
  if (current === null || current === undefined) return null;
  if (previous === null || previous === undefined || previous <= 0) return null;
  return (current - previous) / previous;
}

/** Local calendar day bounds for a YYYY-MM-DD key, or null when malformed. */
export function dayWindow(day: string): { from: number; to: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const start = new Date(year, month - 1, date);
  if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== date)
    return null;
  const end = new Date(year, month - 1, date + 1);
  return { from: start.getTime(), to: end.getTime() };
}

export function outcomeTone(outcome: string): string {
  if (outcome === "completed") return "text-success";
  if (outcome === "failed") return "text-destructive";
  if (outcome === "interrupted") return "text-warning";
  if (outcome === "active") return "text-faint-foreground";
  return "text-muted-foreground";
}

// ---- Run board v2 helpers ---------------------------------------------------

/** Full-precision integer for tooltips, where compact units would hide exact counts. */
export function formatExact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString(i18n.locale || "en");
}

/** Throughput display; one decimal under 100, whole numbers above. */
export function formatSpeedNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 100) return Math.round(value).toLocaleString(i18n.locale || "en");
  return value.toFixed(1);
}

export function formatSpeed(value: number | null | undefined): string {
  const text = formatSpeedNumber(value);
  return text === "—" ? text : `${text} Tok/S`;
}

/** Same sample rule as durations: fewer than 3 samples reads as insufficient. */
export function formatSampleSpeed(
  samples: number,
  value: number | null | undefined,
  empty = "—",
): string {
  if (!samples) return empty;
  if (samples < MIN_SAMPLES) return t`Not enough samples`;
  return formatSpeed(value);
}

export type DeltaTone = "good" | "bad" | "neutral";

export type DeltaInfo = {
  text: string;
  direction: "up" | "down" | "flat";
  tone: DeltaTone;
};

/**
 * Period-over-period delta for stat cells. `higherIsBetter` is null when the
 * metric has no inherent direction (runs, tokens); its arrow stays neutral grey.
 */
export function formatDelta(
  current: number | null | undefined,
  previous: number | null | undefined,
  options: { unit?: "value" | "ratio"; higherIsBetter?: boolean | null } = {},
): DeltaInfo | null {
  if (current === null || current === undefined || !Number.isFinite(current)) return null;
  if (previous === null || previous === undefined || !Number.isFinite(previous)) return null;
  const higher = options.higherIsBetter ?? null;
  const toneOf = (direction: "up" | "down"): DeltaTone => {
    if (higher === null) return "neutral";
    return (direction === "up") === higher ? "good" : "bad";
  };
  if (options.unit === "ratio") {
    const diff = (current - previous) * 100;
    if (Math.abs(diff) < 0.05)
      return { text: t`flat vs previous`, direction: "flat", tone: "neutral" };
    const direction = diff > 0 ? "up" : "down";
    const arrow = direction === "up" ? "↑" : "↓";
    const amount = Math.abs(diff).toFixed(1);
    return {
      text: t`vs previous ${arrow} ${amount}pp`,
      direction,
      tone: toneOf(direction),
    };
  }
  if (previous <= 0) {
    if (current > 0)
      return { text: t`new vs previous`, direction: "up", tone: "neutral" };
    return { text: t`flat vs previous`, direction: "flat", tone: "neutral" };
  }
  const change = ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.5)
    return { text: t`flat vs previous`, direction: "flat", tone: "neutral" };
  const direction = change > 0 ? "up" : "down";
  const arrow = direction === "up" ? "↑" : "↓";
  const amount = Math.abs(change).toFixed(0);
  return {
    text: t`vs previous ${arrow} ${amount}%`,
    direction,
    tone: toneOf(direction),
  };
}

/** Relative time for "last used" cells. */
export function relativeTime(timestamp: number | null | undefined, now = Date.now()): string {
  if (
    timestamp === null ||
    timestamp === undefined ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0
  )
    return "—";
  const diff = now - timestamp;
  if (diff < 60_000) return t`just now`;
  if (diff < 3_600_000) return t`${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return t`${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 30 * 86_400_000) return t`${Math.floor(diff / 86_400_000)}d ago`;
  return formatDateTime(timestamp).slice(0, 5);
}

function weekdayLabels(): string[] {
  return [t`Sun`, t`Mon`, t`Tue`, t`Wed`, t`Thu`, t`Fri`, t`Sat`];
}

/** Weekday label for a YYYY-MM-DD day key, used by heatmap tooltips. */
export function weekdayOf(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return "";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return "";
  return weekdayLabels()[date.getDay()] ?? "";
}

export function sourceBucketLabel(source: string): string {
  if (source === "chat") return t`Chat`;
  if (source === "routine") return t`Scheduled tasks`;
  if (source === "delegation") return t`Delegation`;
  if (source === "other") return t`Other kernel calls`;
  if (source === "unassigned") return t`Unassigned bot`;
  return t`All sources`;
}

export function toolCategoryLabel(category: string): string {
  if (category === "builtin") return t`Built-in tools`;
  if (category === "connector") return t`Connected apps`;
  if (category === "skill") return t`Skills`;
  if (category === "action") return t`LivingBot actions`;
  return category;
}

/** Human label for an installed skill's provenance folder. */
export function skillSourceLabel(source: string): string {
  if (source === "openclaw-bundled") return t`Bundled`;
  if (source === "openclaw-workspace") return t`Workspace`;
  if (source === "openclaw-managed") return t`Managed`;
  if (source === "openclaw-extra") return t`Extension pack`;
  if (source === "openclaw-custodian") return t`Guardian`;
  if (source === "openclaw-workshop") return t`Workshop`;
  return source || t`Unknown source`;
}

/** Token mix shares for a composition strip; zero total yields zero-width parts. */
export function compositionShares(
  input: number,
  cacheRead: number,
  output: number,
): {
  input: number;
  cacheRead: number;
  output: number;
} {
  const sum = Math.max(0, input) + Math.max(0, cacheRead) + Math.max(0, output);
  if (sum <= 0) return { input: 0, cacheRead: 0, output: 0 };
  return {
    input: Math.max(0, input) / sum,
    cacheRead: Math.max(0, cacheRead) / sum,
    output: Math.max(0, output) / sum,
  };
}

/** Cache hit share = cacheRead ÷ (input + cacheRead); null when both are zero. */
export function cacheHitRate(input: number, cacheRead: number): number | null {
  const denominator = input + cacheRead;
  if (denominator <= 0) return null;
  return cacheRead / denominator;
}
