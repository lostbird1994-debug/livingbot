import type { ReactNode } from "react";

/**
 * Floating chart tooltip inside a `relative` chart wrapper. `anchor` is the
 * hovered element's horizontal centre as a 0..1 fraction; the box flips its
 * transform near the edges so it never leaves the card.
 */
export function ChartTooltip({
  open,
  anchor,
  children,
  width = 230,
}: {
  open: boolean;
  anchor: number;
  children: ReactNode;
  width?: number;
}) {
  if (!open) return null;
  const clamped = Math.min(1, Math.max(0, anchor));
  const shift = clamped < 0.25 ? "0%" : clamped > 0.75 ? "-100%" : "-50%";
  return (
    <div
      role="presentation"
      className="board-tip-in pointer-events-none absolute top-1 z-20 rounded-xl border px-3 py-2 text-xs shadow-lg"
      style={{
        left: `${clamped * 100}%`,
        transform: `translateX(${shift})`,
        width,
        maxWidth: "min(260px, 78vw)",
        background: "var(--board-tooltip-bg)",
        color: "var(--board-tooltip-fg)",
        borderColor: "var(--board-tooltip-border)",
      }}
    >
      {children}
    </div>
  );
}

export function TooltipTitle({ children }: { children: ReactNode }) {
  return <div className="mb-1.5 text-xs font-medium">{children}</div>;
}

export function TooltipRow({
  label,
  value,
  swatch,
}: {
  label: ReactNode;
  value: ReactNode;
  swatch?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-0.5">
      <span className="flex min-w-0 items-center gap-1.5 opacity-80">
        {swatch ? (
          <span
            className="size-2 shrink-0 rounded-sm"
            style={{ background: swatch }}
            aria-hidden="true"
          />
        ) : null}
        <span className="truncate">{label}</span>
      </span>
      <span className="shrink-0 font-medium tabular-nums">{value}</span>
    </div>
  );
}
