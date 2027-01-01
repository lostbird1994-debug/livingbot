import { t } from "@lingui/core/macro";
import type { InsightsToolCategory } from "../../../../../../packages/workbench/src/contracts";

export type BoardTheme = "dark" | "light";

/** App appearances that read as a light canvas; every other theme is dark. */
const LIGHT_APP_THEMES = new Set(["light", "porcelain"]);

/**
 * The board follows the app's own appearance so its canvas matches pages like
 * 共享能力 instead of keeping a separate light/dark switch.
 */
export function resolveBoardTheme(): BoardTheme {
  const root = typeof document !== "undefined" ? document.documentElement : null;
  const appearance = root?.dataset.theme;
  if (appearance) return LIGHT_APP_THEMES.has(appearance) ? "light" : "dark";
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
  ) {
    return "light";
  }
  return "dark";
}

/** Calls `onChange` with the current board theme and whenever the app theme changes. */
export function watchBoardTheme(onChange: (theme: BoardTheme) => void): () => void {
  if (typeof document === "undefined") return () => undefined;
  const root = document.documentElement;
  const notify = () => onChange(resolveBoardTheme());
  notify();
  if (typeof MutationObserver === "undefined") return () => undefined;
  const observer = new MutationObserver(notify);
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

export const SERIES_COLORS = [
  "var(--board-series-1)",
  "var(--board-series-2)",
  "var(--board-series-3)",
  "var(--board-series-4)",
  "var(--board-series-5)",
] as const;

export function seriesColor(index: number): string {
  return SERIES_COLORS[index % SERIES_COLORS.length]!;
}

export type MetaEntry<K extends string> = { key: K; label: string; color: string };

/** Outcome legend/stack metadata; labels are resolved at render time so the locale switch applies. */
export function outcomeMeta(): MetaEntry<
  "completed" | "failed" | "cancelled" | "interrupted" | "active"
>[] {
  return [
    { key: "completed", label: t`Completed`, color: "var(--board-success)" },
    { key: "failed", label: t`Failed`, color: "var(--board-danger)" },
    { key: "cancelled", label: t`Cancelled`, color: "var(--board-cancel)" },
    { key: "interrupted", label: t`Interrupted`, color: "var(--board-warn)" },
    { key: "active", label: t`Running`, color: "var(--board-info)" },
  ];
}

export function sourceMeta(): MetaEntry<"chat" | "routine" | "delegation">[] {
  return [
    { key: "chat", label: t`Chat`, color: "var(--board-series-1)" },
    { key: "routine", label: t`Scheduled tasks`, color: "var(--board-series-2)" },
    { key: "delegation", label: t`Delegation`, color: "var(--board-series-4)" },
  ];
}

export function toolCategoryMeta(): MetaEntry<InsightsToolCategory>[] {
  return [
    { key: "builtin", label: t`Built-in tools`, color: "var(--board-series-1)" },
    { key: "connector", label: t`Connected apps`, color: "var(--board-series-2)" },
    { key: "skill", label: t`Skills`, color: "var(--board-series-4)" },
    { key: "action", label: t`LivingBot actions`, color: "var(--board-series-5)" },
  ];
}

export function toolCategoryColor(category: InsightsToolCategory): string {
  return (
    toolCategoryMeta().find((entry) => entry.key === category)?.color ?? "var(--board-series-3)"
  );
}

export const TOKEN_PART_COLORS = {
  input: "var(--board-series-3)",
  cacheRead: "var(--board-series-1)",
  output: "var(--board-series-2)",
} as const;

/** Tone colour for stat deltas; neutral keeps the muted axis tone. */
export function deltaColor(tone: "good" | "bad" | "neutral"): string {
  if (tone === "good") return "var(--board-success)";
  if (tone === "bad") return "var(--board-danger)";
  return "var(--board-axis-text)";
}

/**
 * Plain-language definitions keyed by stat key, shown as the native title on
 * KPI labels so every P50 / P90 / Tok/S / 首响 on the board explains itself.
 */
export function termHint(key: string): string | undefined {
  switch (key) {
    case "runs":
      return t`Runs: one chat reply or one scheduled task execution counts as one run`;
    case "success":
      return t`Success rate = completed ÷ finished runs (excludes running and cancelled)`;
    case "p50":
      return t`Typical duration P50: half of the runs are faster, half are slower (median)`;
    case "p90":
      return t`Slow duration P90: 90% of the runs are faster; shows occasional slow tasks`;
    case "firstResponse":
      return t`First response: time from run start until the model outputs its first token; P50 is the median`;
    case "runSpeed":
    case "speed":
      return t`Turn throughput Tok/S: output tokens ÷ run duration (including tool wait); P50 is the median`;
    case "tokens":
      return t`Tokens: units the model reads and writes; covers input, output and cache`;
    case "tools":
      return t`Tool calls: how many times the model called a tool (deduped by call ID, excludes the dispatch shell)`;
    case "calls":
      return t`Model calls: one per request to the model (including tool turns)`;
    case "failed":
      return t`Failures: runs or tool calls that ended in failure`;
    case "cost":
      return t`Estimated cost: computed from the unit prices configured on the model; shows Unpriced when none is set`;
    case "avgPerRun":
      return t`Average tool calls per run`;
    case "toolCount":
      return t`Distinct tools called in the selected period`;
    case "failureRate":
      return t`Failure rate = failed calls ÷ total tool calls`;
    case "duration":
      return t`Average duration: only counts calls with duration instrumentation`;
    default:
      return undefined;
  }
}
