import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import { ChartTooltip } from "./Tooltip";
import { useElementWidth } from "./useElementWidth";

const MIN_CELL = 14;
const MAX_CELL = 22;
const NARROW_GAP = 2;
const WIDE_GAP = 3;
/** 53 week columns share 52 gaps between them. */
const COLUMNS = 53;
const GAPS = 52;

/**
 * Cell size follows the card width so a wide window stretches the grid instead
 * of leaving it stranded on the left. Below the minimum it keeps 14px cells and
 * lets the container scroll horizontally.
 */
function cellLayout(width: number): { cell: number; gap: number } {
  if (!(width > 0)) return { cell: MIN_CELL, gap: NARROW_GAP };
  const fitted = Math.floor((width - WIDE_GAP * GAPS) / COLUMNS);
  if (fitted >= MIN_CELL) return { cell: Math.min(MAX_CELL, fitted), gap: WIDE_GAP };
  return { cell: MIN_CELL, gap: NARROW_GAP };
}

export type HeatDay = { day: string; value: number };

const HEAT_COLORS = [
  "var(--board-heat-0)",
  "color-mix(in srgb, var(--board-series-1) 26%, transparent)",
  "color-mix(in srgb, var(--board-series-1) 46%, transparent)",
  "color-mix(in srgb, var(--board-series-1) 70%, transparent)",
  "var(--board-series-1)",
];

function parseDay(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

function keyOf(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function levelOf(value: number, max: number): number {
  if (!(value > 0)) return 0;
  const ratio = max > 0 ? value / max : 0;
  if (ratio >= 0.75) return 4;
  if (ratio >= 0.45) return 3;
  if (ratio >= 0.2) return 2;
  return 1;
}

/** Colour key for the heatmap's day intensity. */
export function HeatLegend() {
  const { t } = useLingui();
  return (
    <div className="flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
      <span>{t`Activity level`}</span>
      <span className="flex items-center gap-1">
        <span>{t`Less active`}</span>
        {HEAT_COLORS.map((color, index) => (
          <span
            key={index}
            className="size-3 rounded-[3px]"
            style={{ background: color }}
            aria-hidden="true"
          />
        ))}
        <span>{t`More active`}</span>
      </span>
    </div>
  );
}

/** Calendar heatmap, Monday-first columns, 5 intensity levels plus an empty cell. */
export function HeatMap({
  days,
  metricLabel,
  valueFormat,
  selectedDay = null,
  onSelectDay,
  renderTooltip,
}: {
  days: HeatDay[];
  metricLabel: string;
  valueFormat?: (value: number) => string;
  selectedDay?: string | null;
  onSelectDay?: (day: string) => void;
  renderTooltip?: (day: string, value: number) => ReactNode;
}) {
  const { t, i18n } = useLingui();
  const [active, setActive] = useState<string | null>(null);
  const [focusDay, setFocusDay] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [wrapRef, available] = useElementWidth<HTMLDivElement>(0);
  const { cell: cellSize, gap } = cellLayout(available);
  if (!days.length) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">{t`No activity data yet`}</p>
    );
  }
  const byDay = new Map(days.map((entry) => [entry.day, entry.value]));
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const endDay = sorted[sorted.length - 1]!.day;
  const endDate = parseDay(endDay);
  if (!endDate)
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">{t`No activity data yet`}</p>
    );
  const startDate = new Date(endDate);
  startDate.setDate(startDate.getDate() - 364);
  const cells: { day: string; value: number }[] = [];
  for (let offset = 0; offset < 365; offset += 1) {
    const current = new Date(startDate);
    current.setDate(startDate.getDate() + offset);
    const key = keyOf(current);
    cells.push({ day: key, value: byDay.get(key) ?? 0 });
  }
  const max = Math.max(1, ...cells.map((cell) => cell.value));
  const leading = (startDate.getDay() + 6) % 7;
  const padded: ({ day: string; value: number } | null)[] = [
    ...Array.from({ length: leading }, () => null),
    ...cells,
  ];
  while (padded.length % 7 !== 0) padded.push(null);
  const weeks: ({ day: string; value: number } | null)[][] = [];
  for (let index = 0; index < padded.length; index += 7) {
    weeks.push(padded.slice(index, index + 7));
  }
  const monthLabels: { column: number; label: string }[] = [];
  let lastMonth = "";
  weeks.forEach((week, column) => {
    const first = week.find((cell) => cell !== null);
    if (!first) return;
    const date = parseDay(first.day);
    if (!date) return;
    const month = `${date.getFullYear()}-${date.getMonth()}`;
    if (month !== lastMonth) {
      lastMonth = month;
      monthLabels.push({
        column,
        label: date.toLocaleDateString(i18n.locale || "en", { month: "short" }),
      });
    }
  });
  const format = valueFormat ?? ((value: number) => value.toLocaleString("zh-CN"));
  const activeCell = active ? { day: active, value: byDay.get(active) ?? 0 } : null;
  const activeColumn = active
    ? weeks.findIndex((week) => week.some((cell) => cell?.day === active))
    : -1;
  const anchor = activeColumn >= 0 ? (activeColumn + 0.5) / Math.max(1, weeks.length) : 0;
  const order = cells.map((cell) => cell.day);
  // One tab stop for the whole grid: arrows move day by day or week by week.
  const tabStop =
    focusDay && order.includes(focusDay)
      ? focusDay
      : selectedDay && order.includes(selectedDay)
        ? selectedDay
        : order[order.length - 1]!;
  function moveFocus(from: string, delta: number | "home" | "end") {
    const index = order.indexOf(from);
    if (index < 0) return;
    const next =
      delta === "home"
        ? 0
        : delta === "end"
          ? order.length - 1
          : Math.min(order.length - 1, Math.max(0, index + delta));
    const target = order[next];
    if (!target) return;
    setFocusDay(target);
    setActive(target);
    gridRef.current?.querySelector<HTMLButtonElement>(`button[data-heat-day="${target}"]`)?.focus();
  }
  function onCellKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, day: string) {
    let delta: number | "home" | "end" | null = null;
    if (event.key === "ArrowRight") delta = 7;
    else if (event.key === "ArrowLeft") delta = -7;
    else if (event.key === "ArrowDown") delta = 1;
    else if (event.key === "ArrowUp") delta = -1;
    else if (event.key === "Home") delta = "home";
    else if (event.key === "End") delta = "end";
    if (delta === null) return;
    event.preventDefault();
    moveFocus(day, delta);
  }

  return (
    <div ref={wrapRef} className="relative">
      <div className="overflow-x-auto pb-1">
        <div className="relative w-max">
          <div className="mb-1 flex h-3.5">
            {weeks.map((_, column) => {
              const label = monthLabels.find((entry) => entry.column === column);
              return (
                <span
                  key={column}
                  className="relative block"
                  style={{ width: cellSize, marginRight: gap }}
                >
                  {label ? (
                    <span className="absolute top-0 left-0 text-[11px] leading-none text-muted-foreground whitespace-nowrap">
                      {label.label}
                    </span>
                  ) : null}
                </span>
              );
            })}
          </div>
          <div
            ref={gridRef}
            role="group"
            aria-label={t`Daily ${metricLabel} heatmap for the past year; arrow keys move by day or week`}
            className="flex"
            style={{ gap }}
          >
            {weeks.map((week, column) => (
              <div key={column} className="flex flex-col" style={{ gap }}>
                {week.map((cell, row) =>
                  cell ? (
                    <button
                      key={cell.day}
                      type="button"
                      data-heat-day={cell.day}
                      tabIndex={cell.day === tabStop ? 0 : -1}
                      className="board-focusable board-heat-cell block rounded-[4px] border-0 p-0"
                      style={{
                        width: cellSize,
                        height: cellSize,
                        background: HEAT_COLORS[levelOf(cell.value, max)],
                        boxShadow:
                          selectedDay === cell.day ? "0 0 0 1.5px var(--foreground)" : undefined,
                        animationDelay: `${Math.min(column * 3 + row * 2, 120)}ms`,
                      }}
                      aria-label={`${cell.day} ${metricLabel} ${format(cell.value)}`}
                      aria-pressed={selectedDay === cell.day}
                      onMouseEnter={() => setActive(cell.day)}
                      onMouseLeave={() =>
                        setActive((current) => (current === cell.day ? null : current))
                      }
                      onFocus={() => {
                        setFocusDay(cell.day);
                        setActive(cell.day);
                      }}
                      onBlur={() => setActive((current) => (current === cell.day ? null : current))}
                      onKeyDown={(event) => onCellKeyDown(event, cell.day)}
                      onClick={() => onSelectDay?.(cell.day)}
                    />
                  ) : (
                    <span
                      key={`blank-${column}-${row}`}
                      className="block"
                      style={{ width: cellSize, height: cellSize }}
                      aria-hidden="true"
                    />
                  ),
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <ChartTooltip open={activeCell !== null} anchor={anchor}>
        {activeCell
          ? renderTooltip
            ? renderTooltip(activeCell.day, activeCell.value)
            : `${activeCell.day} · ${format(activeCell.value)}`
          : null}
      </ChartTooltip>
    </div>
  );
}
