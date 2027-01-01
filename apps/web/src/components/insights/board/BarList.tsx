import { useLingui } from "@lingui/react/macro";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { formatPercent } from "../../../lib/insights-format";

export type BarRow = {
  key: string;
  label: ReactNode;
  /** Secondary text under the label. */
  sublabel?: ReactNode;
  value: number;
  valueLabel?: ReactNode;
  share?: number | null;
  color?: string;
  /** Extra content on the right of the value line. */
  trailing?: ReactNode;
  /** Content below the bar (composition strip, badges, etc.). */
  footer?: ReactNode;
  title?: string;
  onClick?: () => void;
  active?: boolean;
};

export function BarList({
  rows,
  emptyText,
  showShare = true,
  onRowClickLabel,
}: {
  rows: BarRow[];
  emptyText?: string;
  showShare?: boolean;
  /** Accessible hint appended to clickable rows. */
  onRowClickLabel?: string;
}) {
  const { t } = useLingui();
  if (!rows.length)
    return <p className="py-4 text-sm text-muted-foreground">{emptyText ?? t`No data yet`}</p>;
  const peak = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className="space-y-2.5">
      {rows.map((row, index) => {
        const width = row.share != null ? row.share : row.value / peak;
        const pct = Math.min(1, Math.max(0, width)) * 100;
        const body = (
          <>
            <span className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{row.label}</span>
                {row.sublabel ? (
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {row.sublabel}
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-muted-foreground">
                <span className="text-foreground">
                  {row.valueLabel ?? Math.round(row.value).toLocaleString("zh-CN")}
                </span>
                {showShare && row.share != null ? (
                  <span className="text-[11px]">{formatPercent(row.share)}</span>
                ) : null}
                {row.trailing}
                {row.onClick ? (
                  <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                ) : null}
              </span>
            </span>
            <span
              className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full"
              style={{ background: "var(--board-track)" }}
              aria-hidden="true"
            >
              <span
                className="board-bar-fill block h-full rounded-full"
                style={{
                  width: `${pct.toFixed(1)}%`,
                  background: row.color ?? "var(--board-series-1)",
                  animationDelay: `${Math.min(index, 10) * 12}ms`,
                }}
              />
            </span>
            {row.footer ? <span className="mt-1.5 block">{row.footer}</span> : null}
          </>
        );
        return (
          <li key={row.key}>
            {row.onClick ? (
              <button
                type="button"
                onClick={row.onClick}
                title={row.title}
                aria-label={
                  onRowClickLabel ? `${onRowClickLabel} ${row.title ?? ""}`.trim() : undefined
                }
                className={`board-focusable block w-full rounded-lg px-2 py-1.5 -mx-2 text-left transition-colors hover:bg-[var(--board-hover)] ${
                  row.active ? "bg-[var(--board-active-bg)]" : ""
                }`}
              >
                {body}
              </button>
            ) : (
              <div title={row.title} className="px-0.5">
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
