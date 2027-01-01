import { useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { formatAxisNumber, tickIndexes } from "./scale";
import { ChartTooltip, TooltipRow, TooltipTitle } from "./Tooltip";

/** Tight upper bound for a KPI sparkline: 1/1.2/1.5/2/2.5/3/4/5/6/8 × 10ⁿ of the peak. */
function trendMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step =
    normalized <= 1
      ? 1
      : normalized <= 1.2
        ? 1.2
        : normalized <= 1.5
          ? 1.5
          : normalized <= 2
            ? 2
            : normalized <= 2.5
              ? 2.5
              : normalized <= 3
                ? 3
                : normalized <= 4
                  ? 4
                  : normalized <= 5
                    ? 5
                    : normalized <= 6
                      ? 6
                      : normalized <= 8
                        ? 8
                        : 10;
  return step * magnitude;
}

export type TrendPoint = {
  /** Short x-axis label, e.g. "12-27". */
  label: string;
  /** Null means the day has no usable sample; the line breaks instead of plotting a zero. */
  value: number | null;
};

/**
 * Daily trend inside a KPI tile. Every point carries its value, the axis names
 * the scale and hovering (or tabbing) a day shows the exact figure.
 */
export function TrendChart({
  points,
  color = "var(--board-series-1)",
  formatValue,
  valueLabel,
  unit,
  emptyText,
  emptyLabel,
  ariaLabel,
  height = 116,
}: {
  points: TrendPoint[];
  color?: string;
  formatValue: (value: number) => string;
  /** Metric name shown inside the hover tooltip, e.g. "Median turn throughput". */
  valueLabel?: string;
  /** Unit appended to the tooltip figure, e.g. "Tok/S". */
  unit?: string;
  /** Shown instead of a number on days without usable samples. */
  emptyLabel?: string;
  /** Message when the whole series has no values. */
  emptyText?: string;
  ariaLabel: string;
  /** Fixed plot height; width follows the card. */
  height?: number;
}) {
  const { t } = useLingui();
  const gradientId = `trend-area-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const sync = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      setMeasured((current) => (next > 0 ? next : current));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const width = measured > 0 ? Math.max(220, measured) : 480;
  const count = points.length;
  const printable = points.filter((point) => point.value !== null).map((point) => point.value!);
  if (!count || printable.length === 0) {
    return (
      <div
        className="flex items-center justify-center text-xs text-muted-foreground"
        style={{ height }}
      >
        {emptyText ?? t`No data in this range`}
      </div>
    );
  }

  const pad = { left: 38, right: 10, top: 20, bottom: 20 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const baseY = pad.top + innerH;
  const max = trendMax(Math.max(...printable));
  const slot = innerW / count;
  const xAt = (index: number) => pad.left + slot * (index + 0.5);
  const yAt = (value: number) => pad.top + innerH * (1 - Math.min(1, Math.max(0, value / max)));
  const ticks = [0, 0.5, 1];
  const labelTicks = new Set(tickIndexes(count, Math.max(2, Math.floor(innerW / 46))));
  const showDots = slot >= 16;
  const showPointLabels = count <= 8 && slot >= 34;
  const activeIndex = active !== null && active < count ? active : null;
  const activePoint = activeIndex !== null ? points[activeIndex] : null;
  const activeAnchor = activeIndex !== null ? xAt(activeIndex) / width : 0;

  type Spot = { x: number; y: number };
  const segments: Spot[][] = [];
  let current: Spot[] = [];
  for (let index = 0; index < count; index += 1) {
    const value = points[index]!.value;
    if (value === null || !Number.isFinite(value)) {
      if (current.length) segments.push(current);
      current = [];
      continue;
    }
    current.push({ x: xAt(index), y: yAt(value) });
  }
  if (current.length) segments.push(current);

  return (
    <div ref={wrapRef} className="relative">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        className="block h-auto w-full overflow-visible"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.16} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        {ticks.map((ratio) => {
          const y = pad.top + innerH * (1 - ratio);
          return (
            <g key={ratio}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke="var(--board-grid)"
                strokeWidth={1}
              />
              {ratio === 0.5 ? null : (
                <text
                  x={pad.left - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize={10}
                  fill="var(--board-axis-text)"
                >
                  {formatAxisNumber(max * ratio)}
                </text>
              )}
            </g>
          );
        })}
        {segments.map((segment, index) =>
          segment.length > 1 ? (
            <path
              key={`area-${index}`}
              d={`M${segment[0]!.x.toFixed(1)},${baseY} ${segment
                .map((point) => `L${point.x.toFixed(1)},${point.y.toFixed(1)}`)
                .join(" ")} L${segment[segment.length - 1]!.x.toFixed(1)},${baseY} Z`}
              fill={`url(#${gradientId})`}
            />
          ) : null,
        )}
        {segments.map((segment, index) =>
          segment.length > 1 ? (
            <polyline
              key={`line-${index}`}
              points={segment
                .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
                .join(" ")}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null,
        )}
        {points.map((point, index) => {
          if (point.value === null || !Number.isFinite(point.value)) {
            if (!showDots) return null;
            return (
              <circle
                key={`gap-${index}`}
                cx={xAt(index)}
                cy={baseY}
                r={2.5}
                fill="none"
                stroke="var(--board-axis-text)"
                strokeWidth={1}
                opacity={0.7}
              />
            );
          }
          const x = xAt(index);
          const y = yAt(point.value);
          return (
            <g key={`pt-${index}`}>
              {showDots ? (
                <circle cx={x} cy={y} r={2.5} fill={color} stroke="var(--card)" strokeWidth={1} />
              ) : null}
              {showPointLabels ? (
                <text
                  x={x}
                  y={y - 7}
                  textAnchor="middle"
                  fontSize={10}
                  fill="var(--board-axis-text)"
                  className="tabular-nums"
                >
                  {formatValue(point.value)}
                </text>
              ) : null}
            </g>
          );
        })}
        {points.map((point, index) =>
          labelTicks.has(index) ? (
            <text
              key={`label-${index}`}
              x={xAt(index)}
              y={height - 4}
              textAnchor="middle"
              fontSize={10}
              fill="var(--board-axis-text)"
              className="tabular-nums"
            >
              {point.label}
            </text>
          ) : null,
        )}
        {activeIndex !== null && activePoint ? (
          <>
            <line
              x1={xAt(activeIndex)}
              x2={xAt(activeIndex)}
              y1={pad.top}
              y2={baseY}
              stroke="var(--board-grid)"
              strokeWidth={1}
              strokeDasharray="2 3"
            />
            <circle
              cx={xAt(activeIndex)}
              cy={
                activePoint.value === null || !Number.isFinite(activePoint.value)
                  ? baseY
                  : yAt(activePoint.value)
              }
              r={4}
              fill={
                activePoint.value === null || !Number.isFinite(activePoint.value)
                  ? "var(--card)"
                  : color
              }
              stroke={
                activePoint.value === null || !Number.isFinite(activePoint.value)
                  ? "var(--board-axis-text)"
                  : "var(--card)"
              }
              strokeWidth={2}
            />
          </>
        ) : null}
        {points.map((point, index) => {
          const text =
            point.value === null
              ? (emptyLabel ?? t`No data`)
              : `${formatValue(point.value)}${unit ? ` ${unit}` : ""}`;
          return (
            // biome-ignore lint/a11y/useSemanticElements: SVG hit areas cannot host a native button; Enter and Space mirror focus.
            <rect
              key={`hit-${index}`}
              x={pad.left + slot * index}
              y={pad.top}
              width={slot}
              height={height - pad.top}
              fill="transparent"
              role="button"
              tabIndex={0}
              aria-label={`${point.label} ${valueLabel ? `${valueLabel} ` : ""}${text}`}
              onMouseEnter={() => setActive(index)}
              onMouseLeave={() => setActive((value) => (value === index ? null : value))}
              onFocus={() => setActive(index)}
              onBlur={() => setActive((value) => (value === index ? null : value))}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setActive(index);
                }
              }}
            />
          );
        })}
      </svg>
      <ChartTooltip open={activeIndex !== null} anchor={activeAnchor} width={220}>
        {activePoint ? (
          <>
            <TooltipTitle>{activePoint.label}</TooltipTitle>
            <TooltipRow
              swatch={activePoint.value === null ? undefined : color}
              label={valueLabel ?? ""}
              value={
                activePoint.value === null
                  ? (emptyLabel ?? t`No data`)
                  : `${formatValue(activePoint.value)}${unit ? ` ${unit}` : ""}`
              }
            />
          </>
        ) : null}
      </ChartTooltip>
    </div>
  );
}
