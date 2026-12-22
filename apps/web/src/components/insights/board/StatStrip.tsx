import type { ReactNode } from "react";
import type { DeltaInfo } from "../../../lib/insights-format";
import { deltaColor } from "./theme";

export type StatItem = {
  key: string;
  label: string;
  value: ReactNode;
  /** Full value shown in the native tooltip when the big number is compacted. */
  valueTitle?: string;
  sub?: ReactNode;
  delta?: DeltaInfo | null;
  /** Per-cell label for the compared period (defaults to "较上期"). */
  deltaPrefix?: string;
};

export function StatStrip({ items }: { items: StatItem[] }) {
  return (
    <div
      className="grid overflow-hidden rounded-2xl border border-border"
      style={{
        gridTemplateColumns: "repeat(auto-fit, minmax(142px, 1fr))",
        background: "var(--card)",
      }}
    >
      {items.map((item, index) => (
        <div
          key={item.key}
          className="min-w-0 px-4 py-3.5"
          style={index === 0 ? undefined : { borderLeft: "1px solid var(--border)" }}
        >
          <div className="truncate text-[11px] leading-4 text-muted-foreground">{item.label}</div>
          <div
            className="mt-1.5 truncate font-semibold leading-none tracking-tight tabular-nums"
            style={{ fontSize: "clamp(18px, 1.6vw, 26px)" }}
            title={item.valueTitle}
          >
            {item.value}
          </div>
          {item.sub ? (
            <div className="mt-1.5 text-[11px] leading-4 text-muted-foreground">{item.sub}</div>
          ) : null}
          {item.delta ? (
            <div
              className="mt-0.5 text-[11px] leading-4 tabular-nums"
              style={{ color: deltaColor(item.delta.tone) }}
            >
              {item.delta.text}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
