import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useState } from "react";
import { formatAxisNumber, niceMax, tickIndexes } from "./scale";
import { ChartTooltip, TooltipRow, TooltipTitle } from "./Tooltip";
import { useElementWidth } from "./useElementWidth";

export type StackedBucket = { key: string; label: string };
export type StackedSeries = { key: string; label: string; color: string };

/**
 * Daily stacked columns with an optional dashed previous-period total line.
 * `values` is keyed bucket → series → count; every bucket may omit zero parts.
 */
export function StackedBars({
  buckets,
  series,
  values,
  previousTotals = null,
  formatValue = (value) => Math.round(value).toLocaleString("zh-CN"),
  formatAxis,
  tooltip,
  ariaLabel,
  height = 220,
  selectedKey = null,
  onSelect,
  dimmed,
  emptyText,
}: {
  buckets: StackedBucket[];
  series: StackedSeries[];
  values: Record<string, Record<string, number>>;
  previousTotals?: number[] | null;
  formatValue?: (value: number) => string;
  formatAxis?: (value: number) => string;
  tooltip?: (bucket: StackedBucket, index: number) => ReactNode;
  ariaLabel: string;
  height?: number;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  /** Padded context days outside the selected range read faded and do not filter on click. */
  dimmed?: (key: string) => boolean;
  emptyText?: string;
}) {
  const { t } = useLingui();
  const [active, setActive] = useState<number | null>(null);
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(760);
  const isDimmed = (key: string) => Boolean(dimmed?.(key));
  const totals = buckets.map((bucket) => {
    const row = values[bucket.key] ?? {};
    return series.reduce((sum, entry) => sum + (row[entry.key] ?? 0), 0);
  });
  const previousHasData = Boolean(previousTotals?.some((value) => value > 0));
  const hasData = totals.some((value) => value > 0) || previousHasData;
  if (!buckets.length || !hasData) {
    return (
      <div className="flex h-44 items-center justify-center text-sm text-muted-foreground">
        {emptyText ?? t`No data in this range`}
      </div>
    );
  }
  const pad = { left: 46, right: 10, top: 12, bottom: 26 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const max = niceMax(Math.max(1, ...totals, ...(previousTotals ?? [])));
  const slot = innerW / buckets.length;
  const barWidth = Math.max(3, Math.min(34, slot * 0.62));
  const axisFormat = formatAxis ?? formatAxisNumber;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xLabels = new Set(tickIndexes(buckets.length, 8));
  const activeIndex = active !== null && active < buckets.length ? active : null;
  const activeBucket = activeIndex !== null ? buckets[activeIndex]! : null;
  const anchor = activeIndex !== null ? (pad.left + slot * (activeIndex + 0.5)) / width : 0;

  return (
    <div ref={wrapRef} className="relative">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block h-auto w-full"
        role="img"
        aria-label={ariaLabel}
      >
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
        {buckets.map((bucket, index) => {
          const x = pad.left + slot * index + (slot - barWidth) / 2;
          let start = 0;
          return (
            <g key={bucket.key}>
              {selectedKey === bucket.key ? (
                <rect
                  x={pad.left + slot * index + 1}
                  y={pad.top - 4}
                  width={Math.max(1, slot - 2)}
                  height={innerH + 4}
                  fill="var(--board-active-bg)"
                  rx={5}
                />
              ) : null}
              <g
                className="board-bar-group"
                opacity={isDimmed(bucket.key) ? 0.32 : 1}
                style={{ animationDelay: `${Math.min(index, 10) * 10}ms` }}
              >
                {series.map((entry) => {
                  const value = values[bucket.key]?.[entry.key] ?? 0;
                  const offset = start;
                  start += value;
                  if (value <= 0) return null;
                  const yTop = pad.top + innerH * (1 - (offset + value) / max);
                  const barHeight = Math.max(0, innerH * (value / max));
                  return (
                    <rect
                      key={entry.key}
                      className="board-bar-seg"
                      x={x}
                      y={yTop}
                      width={barWidth}
                      height={barHeight}
                      fill={entry.color}
                      rx={Math.min(3, barWidth / 2)}
                      opacity={activeIndex === null || activeIndex === index ? 1 : 0.5}
                    />
                  );
                })}
              </g>
            </g>
          );
        })}
        {previousTotals && previousHasData ? (
          <polyline
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth={1.2}
            strokeDasharray="4 4"
            points={previousTotals
              .map((value, index) => {
                if (index >= buckets.length) return null;
                const x = pad.left + slot * (index + 0.5);
                const y = pad.top + innerH * (1 - Math.min(1, Math.max(0, value / max)));
                return `${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .filter(Boolean)
              .join(" ")}
          />
        ) : null}
        {buckets.map((bucket, index) => {
          if (!xLabels.has(index)) return null;
          const x = pad.left + slot * (index + 0.5);
          return (
            <text
              key={bucket.key}
              x={x}
              y={height - 8}
              textAnchor="middle"
              fontSize={10}
              fill="var(--board-axis-text)"
              opacity={isDimmed(bucket.key) ? 0.55 : 1}
            >
              {bucket.label}
            </text>
          );
        })}
        {buckets.map((bucket, index) => {
          const x = pad.left + slot * index;
          const label =
            activeIndex === index ? `${bucket.label}：${formatValue(totals[index] ?? 0)}` : "";
          return (
            // biome-ignore lint/a11y/useSemanticElements: SVG columns cannot host a native button; Enter and Space mirror the click.
            <rect
              key={`hit-${bucket.key}`}
              x={x}
              y={pad.top}
              width={slot}
              height={innerH}
              fill="transparent"
              role="button"
              tabIndex={0}
              aria-disabled={isDimmed(bucket.key) ? true : undefined}
              aria-label={label || `${bucket.label}：${formatValue(totals[index] ?? 0)}`}
              style={{ cursor: isDimmed(bucket.key) ? "default" : undefined }}
              onMouseEnter={() => setActive(index)}
              onMouseLeave={() => setActive((current) => (current === index ? null : current))}
              onFocus={() => setActive(index)}
              onBlur={() => setActive((current) => (current === index ? null : current))}
              onClick={() => {
                if (!isDimmed(bucket.key)) onSelect?.(bucket.key);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  if (!isDimmed(bucket.key)) onSelect?.(bucket.key);
                }
              }}
            />
          );
        })}
      </svg>
      <ChartTooltip open={activeBucket !== null} anchor={anchor}>
        {activeBucket ? (
          tooltip ? (
            tooltip(activeBucket, activeIndex ?? 0)
          ) : (
            <>
              <TooltipTitle>{activeBucket.label}</TooltipTitle>
              {series.map((entry) => (
                <TooltipRow
                  key={entry.key}
                  swatch={entry.color}
                  label={entry.label}
                  value={formatValue(values[activeBucket.key]?.[entry.key] ?? 0)}
                />
              ))}
              <TooltipRow label={t`Total`} value={formatValue(totals[activeIndex ?? 0] ?? 0)} />
            </>
          )
        ) : null}
      </ChartTooltip>
    </div>
  );
}
