import type {
  InsightsSource,
  InsightsTokenSummary,
} from "../../../../packages/workbench/src/contracts";

export type InsightsRangeKey = "today" | "7d" | "30d" | "custom";

export const DAY_MS = 24 * 60 * 60_000;
/** Same cap the workbench API enforces, so the board never asks for a range it will reject. */
export const MAX_INSIGHTS_RANGE_MS = 366 * DAY_MS;

export function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Local-midnight aligned range for the board's quick picks, or the picked calendar days. */
export function resolveInsightsRange(
  key: InsightsRangeKey,
  customFrom: string,
  customTo: string,
  now: number,
): { from: number; to: number } {
  const today = startOfLocalDay(now);
  if (key === "today") return { from: today, to: startOfLocalDay(today + DAY_MS * 1.5) };
  if (key === "30d") {
    const from = new Date(today).setDate(new Date(today).getDate() - 29);
    return { from: startOfLocalDay(from), to: startOfLocalDay(today + DAY_MS * 1.5) };
  }
  if (key === "custom") {
    const from = parseDayInput(customFrom);
    const toStart = parseDayInput(customTo);
    if (from !== null && toStart !== null && toStart >= from) {
      const toDate = new Date(toStart);
      const to = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate() + 1).getTime();
      if (to - from <= MAX_INSIGHTS_RANGE_MS) return { from, to };
    }
  }
  const weekStart = new Date(today).setDate(new Date(today).getDate() - 6);
  return { from: startOfLocalDay(weekStart), to: startOfLocalDay(today + DAY_MS * 1.5) };
}

/** Explains why a custom date pair cannot be queried; null when it is usable. */
export function customRangeNotice(customFrom: string, customTo: string): string | null {
  const from = parseDayInput(customFrom);
  const toStart = parseDayInput(customTo);
  if (from === null || toStart === null) return null;
  if (toStart < from) return "开始日期不能晚于结束日期，当前仍显示近 7 天。";
  const toDate = new Date(toStart);
  const to = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate() + 1).getTime();
  if (to - from > MAX_INSIGHTS_RANGE_MS) return "查看范围最长 366 天，当前仍显示近 7 天。";
  return null;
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
    return seconds ? `${minutes}分${seconds}秒` : `${minutes}分`;
  }
  const totalMinutes = Math.round(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours}小时${minutes}分` : `${hours}小时`;
}

export function formatPercent(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  const value = rate * 100;
  return `${Number.isInteger(Math.round(value * 10) / 10) ? value.toFixed(0) : value.toFixed(1)}%`;
}

export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 100_000_000) return `${(tokens / 100_000_000).toFixed(1)} 亿`;
  if (tokens >= 10_000) return `${(tokens / 10_000).toFixed(1)} 万`;
  return Math.round(tokens).toLocaleString("zh-CN");
}

export function formatCost(summary: InsightsTokenSummary): string {
  if (summary.total === 0 && summary.calls === 0) return "—";
  if (!summary.priced) return "未计价";
  return `¥${summary.cost.toFixed(2)}`;
}

/** Neutral change caption; direction is shown with an arrow, not a judgement colour. */
export function deltaCaption(
  current: number | null,
  previous: number | null,
  unit: "ratio" | "value" = "value",
): string {
  if (current === null || previous === null) return "较上期 —";
  if (unit === "ratio") {
    const diff = (current - previous) * 100;
    if (Math.abs(diff) < 0.05) return "较上期持平";
    return `较上期 ${diff > 0 ? "↑" : "↓"} ${Math.abs(diff).toFixed(1)}pp`;
  }
  if (previous <= 0) return current > 0 ? "较上期新增" : "较上期持平";
  const change = ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.5) return "较上期持平";
  return `较上期 ${change > 0 ? "↑" : "↓"} ${Math.abs(change).toFixed(0)}%`;
}

export function formatDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hour}:${minute}`;
}

export function outcomeLabel(outcome: string): string {
  if (outcome === "completed") return "完成";
  if (outcome === "failed") return "失败";
  if (outcome === "cancelled") return "已取消";
  if (outcome === "interrupted") return "中断";
  return "运行中";
}

export function sourceLabel(source: InsightsSource | "chat" | "routine" | "delegation"): string {
  if (source === "chat") return "普通对话";
  if (source === "routine") return "例行任务";
  if (source === "delegation") return "委派";
  return "全部来源";
}

export function feedbackReasonLabel(reason: string): string {
  if (reason === "misunderstood_question") return "误解了我的问题";
  if (reason === "wrong_context") return "上下文理解错误";
  if (reason === "vague_answer") return "回答模糊、不具体";
  if (reason === "unprofessional") return "回答不专业";
  if (reason === "too_slow") return "速度太慢";
  if (reason === "repeated_mistake") return "重复犯错";
  if (reason === "forgot") return "忘记之前说过的话";
  if (reason === "code_error") return "代码有错误";
  if (reason === "code_format") return "代码格式问题";
  if (reason === "other") return "其他原因";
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
  if (samples < MIN_SAMPLES) return "样本不足";
  return formatDuration(ms);
}

export function formatInteger(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("zh-CN");
}

/** Neutral change caption for a percent metric (percentage points). */
export function formatSignedPercent(
  current: number | null | undefined,
  previous: number | null | undefined,
): string {
  if (current === null || current === undefined || previous === null || previous === undefined)
    return "—";
  if (previous <= 0) return current > 0 ? "新增" : "—";
  const change = ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.5) return "持平";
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
  return Math.round(value).toLocaleString("zh-CN");
}

/** Throughput display; one decimal under 100, whole numbers above. */
export function formatSpeedNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 100) return Math.round(value).toLocaleString("zh-CN");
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
  if (samples < MIN_SAMPLES) return "样本不足";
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
    if (Math.abs(diff) < 0.05) return { text: "较上期持平", direction: "flat", tone: "neutral" };
    const direction = diff > 0 ? "up" : "down";
    return {
      text: `较上期 ${direction === "up" ? "↑" : "↓"} ${Math.abs(diff).toFixed(1)}pp`,
      direction,
      tone: toneOf(direction),
    };
  }
  if (previous <= 0) {
    if (current > 0) return { text: "较上期新增", direction: "up", tone: "neutral" };
    return { text: "较上期持平", direction: "flat", tone: "neutral" };
  }
  const change = ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.5) return { text: "较上期持平", direction: "flat", tone: "neutral" };
  const direction = change > 0 ? "up" : "down";
  return {
    text: `较上期 ${direction === "up" ? "↑" : "↓"} ${Math.abs(change).toFixed(0)}%`,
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
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return formatDateTime(timestamp).slice(0, 5);
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** Weekday label for a YYYY-MM-DD day key, used by heatmap tooltips. */
export function weekdayOf(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return "";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return "";
  return WEEKDAYS[date.getDay()] ?? "";
}

export function sourceBucketLabel(source: string): string {
  if (source === "chat") return "普通对话";
  if (source === "routine") return "例行任务";
  if (source === "delegation") return "委派";
  if (source === "other") return "其他内核调用";
  if (source === "unassigned") return "未归属 Bot";
  return "全部来源";
}

export function toolCategoryLabel(category: string): string {
  if (category === "builtin") return "内置工具";
  if (category === "connector") return "应用连接";
  if (category === "skill") return "技能";
  if (category === "action") return "LivingBot 动作";
  return category;
}

/** Human label for an installed skill's provenance folder. */
export function skillSourceLabel(source: string): string {
  if (source === "openclaw-bundled") return "系统内置";
  if (source === "openclaw-workspace") return "工作区";
  if (source === "openclaw-managed") return "托管";
  if (source === "openclaw-extra") return "扩展包";
  if (source === "openclaw-custodian") return "守护";
  if (source === "openclaw-workshop") return "工坊";
  return source || "未知来源";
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
