import type { ReactNode } from "react";
import type { DeltaInfo } from "../../../lib/insights-format";
import { deltaColor, termHint } from "./theme";

export type StatItem = {
  key: string;
  label: string;
  value: ReactNode;
  /** Full value shown in the native tooltip when the big number is compacted. */
  valueTitle?: string;
  /** Plain-language definition shown on the label; falls back to the shared glossary. */
  hint?: string;
  sub?: ReactNode;
  delta?: DeltaInfo | null;
  /** Per-cell label for the compared period (defaults to "较上期"). */
  deltaPrefix?: string;
};

export function StatStrip({ items, deltaTitle }: { items: StatItem[]; deltaTitle?: string }) {
  return (
    <div
      className="board-kpi grid"
      style={{
        gridTemplateColumns: "repeat(auto-fit, minmax(142px, 1fr))",
      }}
    >
      {items.map((item) => {
        const color = item.delta ? deltaColor(item.delta.tone) : undefined;
        return (
          <div key={item.key} className="min-w-0">
            <div
              className="truncate text-[11px] leading-4 text-muted-foreground"
              title={item.hint ?? termHint(item.key)}
            >
              {item.label}
            </div>
            <div
              className="mt-2 truncate font-semibold leading-none tracking-tight tabular-nums"
              style={{ fontSize: "clamp(21px, 2vw, 28px)" }}
              title={item.valueTitle}
            >
              {item.value}
            </div>
            {item.sub ? (
              <div className="mt-2 text-[11px] leading-4 text-muted-foreground">{item.sub}</div>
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
          </div>
        );
      })}
    </div>
  );
}
