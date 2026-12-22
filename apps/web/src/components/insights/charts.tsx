import type { InsightsPoint } from "../../../../../packages/workbench/src/contracts";
import { formatDuration, formatTokens, MIN_SAMPLES, shortDay } from "../../lib/insights-format";

export type TrendMetricKey =
  | "durationP50Ms"
  | "durationP90Ms"
  | "firstResponseP50Ms"
  | "queueP50Ms"
  | "toolCalls";

const STACK_SERIES = [
  { key: "completed", label: "完成", tone: "text-success" },
  { key: "failed", label: "失败", tone: "text-destructive" },
  { key: "cancelled", label: "已取消", tone: "text-muted-foreground" },
  { key: "interrupted", label: "中断", tone: "text-warning" },
  { key: "active", label: "运行中", tone: "text-faint-foreground" },
] as const;

export type StackKey = (typeof STACK_SERIES)[number]["key"];

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

export function StackedRunChart({
  points,
  selectedDay,
  hidden,
  onToggle,
  onSelectDay,
  label,
}: {
  points: InsightsPoint[];
  selectedDay: string | null;
  hidden: Set<StackKey>;
  onToggle: (key: StackKey) => void;
  onSelectDay: (day: string | null) => void;
  label: string;
}) {
  const width = 560;
  const height = 220;
  const padding = { left: 34, right: 8, top: 14, bottom: 28 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const visible = STACK_SERIES.filter((series) => !hidden.has(series.key));
  const totals = points.map((point) => visible.reduce((sum, series) => sum + point[series.key], 0));
  const hasRuns = points.some((point) => point.runs > 0);
  const max = niceMax(Math.max(1, ...totals));
  const slot = points.length ? innerW / points.length : innerW;
  const barWidth = Math.max(4, Math.min(34, slot * 0.62));

  return (
    <div className="flex h-full flex-col">
      <fieldset aria-label="图例" className="m-0 mb-2 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
        {STACK_SERIES.map((series) => {
          const off = hidden.has(series.key);
          return (
            <button
              key={series.key}
              type="button"
              aria-pressed={!off}
              onClick={() => onToggle(series.key)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition ${
                off
                  ? "border-border text-muted-foreground line-through"
                  : "border-border text-foreground"
              }`}
            >
              <span className={`size-2 rounded-sm bg-current ${series.tone}`} aria-hidden />
              {series.label}
            </button>
          );
        })}
      </fieldset>
      {!hasRuns ? (
        <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
          所选区间没有运行记录
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full"
          role="img"
          aria-label={label}
        >
          {[0, 0.5, 1].map((ratio) => {
            const y = padding.top + innerH * (1 - ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padding.left}
                  x2={width - padding.right}
                  y1={y}
                  y2={y}
                  className="stroke-border"
                  strokeWidth={1}
                />
                <text
                  x={padding.left - 6}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-faint-foreground text-[10px]"
                >
                  {Math.round(max * ratio)}
                </text>
              </g>
            );
          })}
          {points.map((point, index) => {
            const x = padding.left + slot * index + (slot - barWidth) / 2;
            let y = padding.top + innerH;
            const total = totals[index]!;
            const selected = selectedDay === point.day;
            return (
              // biome-ignore lint/a11y/useSemanticElements: SVG bars cannot host a native button; Enter and Space mirror the click.
              <g
                key={point.day}
                role="button"
                tabIndex={0}
                aria-label={`${point.day}，共 ${point.runs} 次运行，完成 ${point.completed}，失败 ${point.failed}，已取消 ${point.cancelled}，中断 ${point.interrupted}`}
                onClick={() => onSelectDay(selected ? null : point.day)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectDay(selected ? null : point.day);
                  }
                }}
                className="cursor-pointer outline-none focus-visible:opacity-70"
              >
                <title>{`${point.day}：共 ${point.runs} 次（完成 ${point.completed} · 失败 ${point.failed} · 取消 ${point.cancelled} · 中断 ${point.interrupted}）`}</title>
                <rect
                  x={padding.left + slot * index}
                  y={padding.top}
                  width={slot}
                  height={innerH}
                  className={selected ? "fill-accent" : "fill-transparent"}
                />
                {visible.map((series) => {
                  const value = point[series.key];
                  if (value <= 0) return null;
                  const segment = (value / max) * innerH;
                  y -= segment;
                  return (
                    <rect
                      key={series.key}
                      x={x}
                      y={y}
                      width={barWidth}
                      height={Math.max(1, segment)}
                      rx={1.5}
                      className={series.tone}
                      fill="currentColor"
                    />
                  );
                })}
                {index % Math.ceil(points.length / 7) === 0 || index === points.length - 1 ? (
                  <text
                    x={padding.left + slot * index + slot / 2}
                    y={height - 8}
                    textAnchor="middle"
                    className="fill-muted-foreground text-[10px]"
                  >
                    {shortDay(point.day)}
                  </text>
                ) : null}
                {total > 0 && selected ? (
                  <circle
                    cx={padding.left + slot * index + slot / 2}
                    cy={padding.top - 4}
                    r={2}
                    className="fill-foreground"
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

export function TrendLineChart({
  points,
  previous,
  metric,
  compare,
  label,
}: {
  points: InsightsPoint[];
  previous: InsightsPoint[];
  metric: TrendMetricKey;
  compare: boolean;
  label: string;
}) {
  const width = 560;
  const height = 220;
  const padding = { left: 44, right: 12, top: 14, bottom: 28 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  // Quantiles with fewer than MIN_SAMPLES samples stay empty instead of drawing noise.
  const metricValue = (point: InsightsPoint, key: TrendMetricKey): number | null => {
    if (key === "toolCalls") return point.toolCalls;
    const samples =
      key === "durationP50Ms" || key === "durationP90Ms"
        ? point.completed + point.failed + point.cancelled + point.interrupted
        : point.runs;
    if (samples < MIN_SAMPLES) return null;
    return point[key];
  };
  const current = points.map((point) => metricValue(point, metric));
  const prior = previous.map((point) => metricValue(point, metric));
  const alignPrior = (): (number | null)[] => {
    if (!compare || !prior.length) return current.map(() => null);
    if (prior.length >= current.length) return prior.slice(prior.length - current.length);
    return [...prior.map(() => null), ...prior].slice(-current.length);
  };
  const priorAligned = alignPrior();
  const allValues = [...current, ...priorAligned].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value),
  );
  const max = niceMax(Math.max(1, ...allValues));
  const xOf = (index: number) =>
    points.length <= 1
      ? padding.left + innerW / 2
      : padding.left + (innerW * index) / (points.length - 1);
  const yOf = (value: number) => padding.top + innerH * (1 - value / max);
  const format = (value: number) =>
    metric === "toolCalls" ? formatTokens(value) : formatDuration(value);
  const polyline = (values: (number | null)[]) =>
    values
      .map((value, index) =>
        typeof value === "number" && Number.isFinite(value)
          ? `${index === 0 || typeof values[index - 1] !== "number" ? "M" : "L"}${xOf(index).toFixed(1)},${yOf(value).toFixed(1)}`
          : "",
      )
      .filter(Boolean)
      .join(" ");
  const hasData = allValues.length > 0;

  return (
    <div className="flex h-full flex-col">
      {compare && previous.length > 0 ? (
        <div className="mb-2 flex items-center gap-4 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-foreground" aria-hidden />
            本期
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-0.5 w-4 border-t border-dashed border-muted-foreground"
              aria-hidden
            />
            上一周期
          </span>
        </div>
      ) : (
        <div className="mb-2 h-4" />
      )}
      {points.length === 0 || !hasData ? (
        <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
          所选区间没有该指标样本
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full"
          role="img"
          aria-label={label}
        >
          {[0, 0.5, 1].map((ratio) => {
            const y = padding.top + innerH * (1 - ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padding.left}
                  x2={width - padding.right}
                  y1={y}
                  y2={y}
                  className="stroke-border"
                  strokeWidth={1}
                />
                <text
                  x={padding.left - 6}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-faint-foreground text-[10px]"
                >
                  {format(max * ratio)}
                </text>
              </g>
            );
          })}
          {compare ? (
            <path
              d={polyline(priorAligned)}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray="4 3"
              className="stroke-muted-foreground"
            />
          ) : null}
          <path d={polyline(current)} fill="none" strokeWidth={2} className="stroke-foreground" />
          {current.map((value, index) => {
            if (typeof value !== "number" || !Number.isFinite(value)) return null;
            const point = points[index]!;
            const priorValue = priorAligned[index];
            return (
              <g key={point.day} className="group">
                <title>{`${point.day}：${format(value)}${typeof priorValue === "number" ? `（上一周期 ${format(priorValue)}）` : ""}`}</title>
                <circle
                  cx={xOf(index)}
                  cy={yOf(value)}
                  r={2.5}
                  className="fill-background stroke-foreground"
                  strokeWidth={2}
                />
                <rect
                  x={xOf(index) - innerW / Math.max(1, points.length) / 2}
                  y={padding.top}
                  width={innerW / Math.max(1, points.length)}
                  height={innerH}
                  className="fill-transparent"
                />
              </g>
            );
          })}
          {points.map((point, index) =>
            index % Math.ceil(points.length / 7) === 0 || index === points.length - 1 ? (
              <text
                key={point.day}
                x={xOf(index)}
                y={height - 8}
                textAnchor="middle"
                className="fill-muted-foreground text-[10px]"
              >
                {shortDay(point.day)}
              </text>
            ) : null,
          )}
        </svg>
      )}
    </div>
  );
}
