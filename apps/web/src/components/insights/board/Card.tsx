import type { ReactNode } from "react";
import { useStickyState } from "../../../lib/insights-sticky";

export function BoardCard({
  title,
  subtitle,
  action,
  children,
  className = "",
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`board-section min-w-0 ${className}`}>
      {title || action ? (
        <div className="mb-3.5 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            {title ? (
              <h2 className="text-[13px] leading-5 font-semibold tracking-tight">{title}</h2>
            ) : null}
            {subtitle ? (
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{subtitle}</p>
            ) : null}
          </div>
          {action ? <div className="flex flex-wrap items-center gap-1.5">{action}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function BoardNotes({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <div className="space-y-1 px-1 text-[11px] leading-relaxed text-muted-foreground">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}

/**
 * A <details> block whose open state survives tab switches. Disclosure widgets
 * are a memorised choice ("I opened the definitions"), so they persist for the
 * browser session like card-level toggles do.
 */
export function StickyDetails({
  storageKey,
  summary,
  children,
  className = "",
}: {
  storageKey: string;
  summary: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useStickyState<boolean>(storageKey, false);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className={`board-section ${className}`}
    >
      <summary className="cursor-pointer text-[13px] leading-5 font-semibold tracking-tight">
        {summary}
      </summary>
      {children}
    </details>
  );
}

export function Badge({
  children,
  color,
  title,
}: {
  children: ReactNode;
  color?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] leading-4 whitespace-nowrap"
      style={{
        background: color ? `color-mix(in srgb, ${color} 18%, transparent)` : "var(--board-track)",
        color: color ?? "var(--muted-foreground)",
      }}
    >
      {children}
    </span>
  );
}

export function SubBar({
  value,
  color = "var(--board-series-1)",
  max = 1,
  height = 6,
}: {
  value: number;
  color?: string;
  max?: number;
  height?: number;
}) {
  const pct = max > 0 ? Math.min(1, Math.max(0, value / max)) * 100 : 0;
  return (
    <span
      className="block w-full overflow-hidden rounded-full"
      style={{ height, background: "var(--board-track)" }}
      aria-hidden="true"
    >
      <span
        className="board-bar-fill block h-full rounded-full"
        style={{ width: `${pct.toFixed(1)}%`, background: color }}
      />
    </span>
  );
}
