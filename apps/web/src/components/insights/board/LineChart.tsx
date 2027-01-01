import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useState } from "react";
import { formatAxisNumber, niceMax, tickIndexes } from "./scale";
import { ChartTooltip, TooltipRow, TooltipTitle } from "./Tooltip";
import { useElementWidth } from "./useElementWidth";

export type LineSeries = {
  key: string;
  label: string;
  color: string;
  values: (number | null)[];
  dashed?: boolean;
};

/**
 * Multi-series line chart. Nulls break the line (no fake zeros); a single point
 * still renders a dot so sparse ranges stay visible.
 */
export function LineChart({
  labels,
  series,
  formatValue = (value) => value.toLocaleString("zh-CN"),
  formatAxis,
  ariaLabel,
  height = 220,
  tooltip,
  selectedIndex = null,
  onSelectIndex,
  focusRange = null,
  emptyText,
}: {
  labels: string[];
  series: LineSeries[];
  formatValue?: (value: number) => string;
  formatAxis?: (value: number) => string;
  ariaLabel: string;
  height?: number;
  tooltip?: (index: number) => ReactNode;
  selectedIndex?: number | null;
  onSelectIndex?: (index: number) => void;
  /** Inclusive index band of the selected range; shaded on the plot, outside labels fade. */
  focusRange?: { from: number; to: number } | null;
  emptyText?: string;
}) {
  const { t } = useLingui();
  const [active, setActive] = useState<number | null>(null);
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(760);
  const count = labels.length;
  const hasData = series.some((entry) => entry.values.some((value) => value !== null && value > 0));
  if (!count || !hasData) {
    return (
      <div className="flex h-44 items-center justify-center text-sm text-muted-foreground">
        {emptyText ?? t`No data in this range`}
      </div>
    );
  }
  const pad = { left: 46, right: 10, top: 12, bottom: 26 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const maxValue = Math.max(
    1,
    ...series.flatMap((entry) =>
      entry.values.map((value) => (value !== null && Number.isFinite(value) ? value : 0)),
    ),
  );
  const max = niceMax(maxValue);
  const slot = innerW / count;
  const xAt = (index: number) => pad.left + slot * (index + 0.5);
  const yAt = (value: number) => pad.top + innerH * (1 - Math.min(1, Math.max(0, value / max)));
  const axisFormat = formatAxis ?? formatAxisNumber;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xLabels = new Set(tickIndexes(count, 8));
  const activeIndex = active !== null && active < count ? active : null;
  const anchor = activeIndex !== null ? xAt(activeIndex) / width : 0;
  const dotIndex = activeIndex ?? selectedIndex;

  return (
    <div ref={wrapRef} className="relative">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block h-auto w-full"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          {series.map((entry, index) => (
            <linearGradient
              key={entry.key}
              id={`board-area-${entry.key}-${index}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={entry.color} stopOpacity={0.14} />
              <stop offset="100%" stopColor={entry.color} stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>
        {focusRange ? (
          <rect
            className="board-fade-in"
            x={pad.left + slot * Math.max(0, focusRange.from)}
            y={pad.top}
            width={slot * (Math.min(count, focusRange.to + 1) - Math.max(0, focusRange.from))}
            height={innerH}
            fill="var(--board-active-bg)"
            rx={4}
          />
        ) : null}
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
              <text
                x={pad.left - 6}
                y={y + 3}
                textAnchor="end"
                fontSize={10}
                fill="var(--board-axis-text)"
              >
                {axisFormat(max * ratio)}
              </text>
            </g>
          );
        })}
        {series.map((entry, seriesIndex) => {
          const segments: { x: number; y: number }[][] = [];
          let current: { x: number; y: number }[] = [];
          for (let index = 0; index < Math.min(count, entry.values.length); index += 1) {
            const value = entry.values[index];
            if (value === null || value === undefined || !Number.isFinite(value)) {
              if (current.length) segments.push(current);
              current = [];
              continue;
            }
            current.push({ x: xAt(index), y: yAt(value) });
          }
          if (current.length) segments.push(current);
          return (
            <g key={entry.key}>
              {seriesIndex === 0
                ? segments.map((segment, index) =>
                    segment.length > 1 ? (
                      <path
                        key={index}
                        className="board-fade-in"
                        d={`M${segment[0]!.x.toFixed(1)},${pad.top + innerH} ${segment
                          .map((point) => `L${point.x.toFixed(1)},${point.y.toFixed(1)}`)
                          .join(
                            " ",
                          )} L${segment[segment.length - 1]!.x.toFixed(1)},${pad.top + innerH} Z`}
                        fill={`url(#board-area-${entry.key}-${seriesIndex})`}
                        opacity={entry.dashed ? 0 : 1}
                      />
                    ) : null,
                  )
                : null}
              {segments.map((segment, index) =>
                segment.length > 1 ? (
                  <polyline
                    key={index}
                    className={entry.dashed ? undefined : "board-line-draw"}
                    pathLength={entry.dashed ? undefined : 1}
                    points={segment
                      .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
                      .join(" ")}
                    fill="none"
                    stroke={entry.color}
                    strokeWidth={entry.dashed ? 1.2 : 2}
                    strokeDasharray={entry.dashed ? "4 4" : undefined}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    style={{ animationDelay: `${seriesIndex * 40}ms` }}
                  />
                ) : null,
              )}
              {segments
                .filter((segment) => segment.length === 1)
                .map((segment, index) => (
                  <circle
                    key={`dot-${index}`}
                    cx={segment[0]!.x}
                    cy={segment[0]!.y}
                    r={2.5}
                    fill={entry.color}
                  />
                ))}
              {dotIndex !== null && dotIndex < entry.values.length
                ? (() => {
                    const value = entry.values[dotIndex];
                    if (value === null || value === undefined || !Number.isFinite(value))
                      return null;
                    return (
                      <circle
                        cx={xAt(dotIndex)}
                        cy={yAt(value)}
                        r={3.5}
                        fill={entry.color}
                        stroke="var(--card)"
                        strokeWidth={1.5}
                      />
                    );
                  })()
                : null}
            </g>
          );
        })}
        {activeIndex !== null ? (
          <line
            x1={xAt(activeIndex)}
            x2={xAt(activeIndex)}
            y1={pad.top}
            y2={pad.top + innerH}
            stroke="var(--board-grid)"
            strokeWidth={1}
            strokeDasharray="2 3"
          />
        ) : null}
        {labels.map((label, index) =>
          xLabels.has(index) ? (
            <text
              key={`${label}-${index}`}
              x={xAt(index)}
              y={height - 8}
              textAnchor="middle"
              fontSize={10}
              fill="var(--board-axis-text)"
              opacity={focusRange && (index < focusRange.from || index > focusRange.to) ? 0.55 : 1}
            >
              {label}
            </text>
          ) : null,
        )}
        {labels.map((label, index) => {
          const hoverValues = series
            .map((entry) => {
              const value = entry.values[index];
              return value === null || value === undefined
                ? null
                : `${entry.label} ${formatValue(value)}`;
            })
            .filter(Boolean)
            .join("，");
          return (
            // biome-ignore lint/a11y/useSemanticElements: SVG hit areas cannot host a native button; Enter and Space mirror the click.
            <rect
              key={`hit-${label}-${index}`}
              x={pad.left + slot * index}
              y={pad.top}
              width={slot}
              height={innerH}
              fill="transparent"
              role="button"
              tabIndex={0}
              aria-label={`${label}${hoverValues ? `：${hoverValues}` : ""}`}
              onMouseEnter={() => setActive(index)}
              onMouseLeave={() => setActive((current) => (current === index ? null : current))}
              onFocus={() => setActive(index)}
              onBlur={() => setActive((current) => (current === index ? null : current))}
              onClick={() => onSelectIndex?.(index)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelectIndex?.(index);
                }
              }}
            />
          );
        })}
      </svg>
      <ChartTooltip open={activeIndex !== null} anchor={anchor}>
        {activeIndex !== null ? (
          tooltip ? (
            tooltip(activeIndex)
          ) : (
            <>
              <TooltipTitle>{labels[activeIndex]}</TooltipTitle>
              {series.map((entry) => {
                const value = entry.values[activeIndex];
                return (
                  <TooltipRow
                    key={entry.key}
                    swatch={entry.dashed ? undefined : entry.color}
                    label={entry.label}
                    value={value === null || value === undefined ? "—" : formatValue(value)}
                  />
                );
              })}
            </>
          )
        ) : null}
      </ChartTooltip>
    </div>
  );
}
