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

export const OUTCOME_META: MetaEntry<
  "completed" | "failed" | "cancelled" | "interrupted" | "active"
>[] = [
  { key: "completed", label: "完成", color: "var(--board-success)" },
  { key: "failed", label: "失败", color: "var(--board-danger)" },
  { key: "cancelled", label: "已取消", color: "var(--board-cancel)" },
  { key: "interrupted", label: "中断", color: "var(--board-warn)" },
  { key: "active", label: "运行中", color: "var(--board-info)" },
];

export const SOURCE_META: MetaEntry<"chat" | "routine" | "delegation">[] = [
  { key: "chat", label: "普通对话", color: "var(--board-series-1)" },
  { key: "routine", label: "例行任务", color: "var(--board-series-2)" },
  { key: "delegation", label: "委派", color: "var(--board-series-4)" },
];

export const TOOL_CATEGORY_META: MetaEntry<InsightsToolCategory>[] = [
  { key: "builtin", label: "内置工具", color: "var(--board-series-1)" },
  { key: "connector", label: "应用连接", color: "var(--board-series-2)" },
  { key: "skill", label: "技能", color: "var(--board-series-4)" },
  { key: "action", label: "LivingBot 动作", color: "var(--board-series-5)" },
];

export function toolCategoryColor(category: InsightsToolCategory): string {
  return (
    TOOL_CATEGORY_META.find((entry) => entry.key === category)?.color ?? "var(--board-series-3)"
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
