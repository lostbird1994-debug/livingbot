import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

export type DonutSlice = { key: string; label: string; value: number; color: string };

function polar(cx: number, cy: number, radius: number, angle: number) {
  return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) };
}

function slicePath(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  start: number,
  end: number,
): string {
  const large = end - start > Math.PI ? 1 : 0;
  const outerStart = polar(cx, cy, rOuter, start);
  const outerEnd = polar(cx, cy, rOuter, end);
  const innerEnd = polar(cx, cy, rInner, end);
  const innerStart = polar(cx, cy, rInner, start);
  return [
    `M${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
    `A${rOuter} ${rOuter} 0 ${large} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
    `L${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
    `A${rInner} ${rInner} 0 ${large} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

/**
 * Part-to-whole ring. Slices are pointer-shortcuts for filtering; the legend
 * built by the caller stays the keyboard-accessible control.
 */
export function DonutChart({
  slices,
  ariaLabel,
  centerValue,
  centerLabel,
  formatValue = (value) => Math.round(value).toLocaleString("zh-CN"),
  selectedKey = null,
  onSelect,
  size = 152,
  thickness = 18,
  emptyText,
}: {
  slices: DonutSlice[];
  ariaLabel: string;
  centerValue?: string;
  centerLabel?: string;
  formatValue?: (value: number) => string;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  size?: number;
  thickness?: number;
  emptyText?: string;
}) {
  const { t } = useLingui();
  const [hover, setHover] = useState<string | null>(null);
  const positive = slices.filter((slice) => slice.value > 0);
  const total = positive.reduce((sum, slice) => sum + slice.value, 0);
  if (total <= 0) {
    return (
      <div
        className="flex items-center justify-center text-xs text-muted-foreground"
        style={{ height: size, width: size }}
      >
        {emptyText ?? t`No data yet`}
      </div>
    );
  }
  const cx = size / 2;
  const cy = size / 2;
  const rOuter = size / 2 - 2;
  const rInner = rOuter - thickness;
  const activeKey = hover ?? selectedKey;
  const activeSlice = positive.find((slice) => slice.key === activeKey) ?? null;
  const gap = positive.length > 1 ? 0.028 : 0;
  let angle = -Math.PI / 2;
  const paths = positive.map((slice) => {
    const sweep = (slice.value / total) * Math.PI * 2;
    const start = angle + gap / 2;
    const end = angle + sweep - gap / 2;
    angle += sweep;
    return { slice, start, end, share: slice.value / total };
  });
  const displayValue = activeSlice ? formatValue(activeSlice.value) : (centerValue ?? formatValue(total));
  const displayLabel = activeSlice ? activeSlice.label : centerLabel;

  return (
    <div
      className="relative shrink-0"
      style={{ width: size, height: size }}
      onMouseLeave={() => setHover(null)}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={ariaLabel}
        className="block"
      >
        {paths.length === 1 ? (
          <circle
            cx={cx}
            cy={cy}
            r={(rOuter + rInner) / 2}
            fill="none"
            stroke={paths[0]!.slice.color}
            strokeWidth={thickness}
            style={{ cursor: onSelect ? "pointer" : undefined }}
            onClick={onSelect ? () => onSelect(paths[0]!.slice.key) : undefined}
          />
        ) : (
          paths.map(({ slice, start, end, share }) => {
            const dimmed = activeKey !== null && activeKey !== slice.key;
            return (
              <path
                key={slice.key}
                d={slicePath(cx, cy, rOuter, rInner, start, end)}
                fill={slice.color}
                opacity={dimmed ? 0.3 : 1}
                className="board-fade-in"
                style={{ transition: "opacity 150ms ease", cursor: onSelect ? "pointer" : undefined }}
                onMouseEnter={() => setHover(slice.key)}
                onClick={onSelect ? () => onSelect(slice.key) : undefined}
              >
                <title>{t`${slice.label}: ${formatValue(slice.value)} (${Math.round(share * 100)}%)`}</title>
              </path>
            );
          })
        )}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
        <span
          className="max-w-full truncate font-semibold leading-none tracking-tight tabular-nums"
          style={{ fontSize: size >= 150 ? 21 : 17 }}
        >
          {displayValue}
        </span>
        {displayLabel ? (
          <span className="mt-1.5 max-w-full truncate text-[11px] leading-4 text-muted-foreground">
            {displayLabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}
