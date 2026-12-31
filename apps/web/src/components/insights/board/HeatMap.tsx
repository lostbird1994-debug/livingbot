import type { ReactNode } from "react";
import { useState } from "react";
import { ChartTooltip } from "./Tooltip";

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
  const [active, setActive] = useState<string | null>(null);
  if (!days.length) {
    return <p className="py-6 text-center text-sm text-muted-foreground">暂无活动数据</p>;
  }
  const byDay = new Map(days.map((entry) => [entry.day, entry.value]));
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const endDay = sorted[sorted.length - 1]!.day;
  const endDate = parseDay(endDay);
  if (!endDate)
    return <p className="py-6 text-center text-sm text-muted-foreground">暂无活动数据</p>;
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
      monthLabels.push({ column, label: `${date.getMonth() + 1}月` });
    }
  });
  const format = valueFormat ?? ((value: number) => value.toLocaleString("zh-CN"));
  const activeCell = active ? { day: active, value: byDay.get(active) ?? 0 } : null;
  const activeColumn = active
    ? weeks.findIndex((week) => week.some((cell) => cell?.day === active))
    : -1;
  const anchor = activeColumn >= 0 ? (activeColumn + 0.5) / Math.max(1, weeks.length) : 0;

  return (
    <div className="relative">
      <div className="overflow-x-auto pb-1">
        <div className="relative w-max">
          <div className="mb-1 flex h-3.5">
            {weeks.map((_, column) => {
              const label = monthLabels.find((entry) => entry.column === column);
              return (
                <span key={column} className="relative block" style={{ width: 12, marginRight: 3 }}>
                  {label ? (
                    <span className="absolute left-0 top-0 text-[10px] leading-none text-muted-foreground whitespace-nowrap">
                      {label.label}
                    </span>
                  ) : null}
                </span>
              );
            })}
          </div>
          <div className="flex" style={{ gap: 3 }}>
            {weeks.map((week, column) => (
              <div key={column} className="flex flex-col" style={{ gap: 3, marginRight: 0 }}>
                {week.map((cell, row) =>
                  cell ? (
                    <button
                      key={cell.day}
                      type="button"
                      className="board-focusable board-heat-cell block size-3 rounded-[3px] border-0 p-0"
                      style={{
                        background: HEAT_COLORS[levelOf(cell.value, max)],
                        boxShadow:
                          selectedDay === cell.day ? "0 0 0 1.5px var(--foreground)" : undefined,
                        animationDelay: `${Math.min(column * 6 + row * 8, 460)}ms`,
                      }}
                      aria-label={`${cell.day} ${metricLabel} ${format(cell.value)}`}
                      aria-pressed={selectedDay === cell.day}
                      onMouseEnter={() => setActive(cell.day)}
                      onMouseLeave={() =>
                        setActive((current) => (current === cell.day ? null : current))
                      }
                      onFocus={() => setActive(cell.day)}
                      onBlur={() => setActive((current) => (current === cell.day ? null : current))}
                      onClick={() => onSelectDay?.(cell.day)}
                    />
                  ) : (
                    <span
                      key={`blank-${column}-${row}`}
                      className="block size-3"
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
