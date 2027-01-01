import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { DeltaInfo } from "../../../lib/insights-format";
import { TrendChart, type TrendPoint } from "./TrendChart";
import { deltaColor, termHint } from "./theme";

export type BigStatTrend = {
  points: TrendPoint[];
  /** Compact formatter shared by point labels and the tooltip, e.g. 23.5 / 1.2 万. */
  format: (value: number) => string;
  /** Unit appended to the tooltip figure. */
  unit?: string;
  /** Metric name inside the tooltip, e.g. "Median turn throughput". */
  valueLabel?: string;
  /** Shown on days without usable samples. */
  emptyLabel?: string;
};

export type BigStatItem = {
  key: string;
  label: string;
  value: ReactNode;
  valueTitle?: string;
  /** Small unit suffix that sits on the number's baseline. */
  unit?: string;
  sub?: ReactNode;
  delta?: DeltaInfo | null;
  /** Optional daily series drawn as a chart under the number. */
  trend?: BigStatTrend;
  trendColor?: string;
  trendLabel?: string;
  /** Short plain-language definition, shown as a native hover title on the label. */
  hint?: string;
};

/** Top-tier KPI cards: the two numbers a normal user reads first. */
export function BigStats({ items, deltaTitle }: { items: BigStatItem[]; deltaTitle?: string }) {
  const { t } = useLingui();
  return (
    <div
      className="board-kpi grid"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}
    >
      {items.map((item) => {
        const color = item.delta ? deltaColor(item.delta.tone) : undefined;
        return (
          <div key={item.key} className="min-w-0">
            <div
              className="truncate text-xs leading-5 text-muted-foreground"
              title={item.hint ?? termHint(item.key)}
            >
              {item.label}
            </div>
            <div className="mt-2 flex items-end justify-between gap-3">
              <div className="flex min-w-0 items-baseline gap-1.5">
                <span
                  className="truncate font-semibold leading-none tracking-tight tabular-nums"
                  style={{ fontSize: "clamp(30px, 3.4vw, 40px)" }}
                  title={item.valueTitle}
                >
                  {item.value}
                </span>
                {item.unit ? (
                  <span className="shrink-0 text-[13px] leading-none font-medium text-muted-foreground">
                    {item.unit}
                  </span>
                ) : null}
              </div>
            </div>
            {item.sub ? (
              <div className="mt-2 text-xs leading-5 text-muted-foreground">{item.sub}</div>
            ) : null}
            {item.delta && color ? (
              <div className="mt-2 flex">
                <span
                  className="board-delta inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] leading-4 font-medium tabular-nums"
                  title={deltaTitle}
                  style={{
                    color,
                    background: `color-mix(in srgb, ${color} 11%, transparent)`,
                  }}
                >
                  {item.delta.text}
                </span>
              </div>
            ) : null}
            {item.trend && item.trend.points.length > 1 ? (
              <div className="mt-3">
                <TrendChart
                  points={item.trend.points}
                  color={item.trendColor ?? "var(--board-series-1)"}
                  formatValue={item.trend.format}
                  valueLabel={item.trend.valueLabel}
                  unit={item.trend.unit}
                  emptyLabel={item.trend.emptyLabel}
                  ariaLabel={item.trendLabel ?? t`Daily trend of ${item.label}`}
                />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
