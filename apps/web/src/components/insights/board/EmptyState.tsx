import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

export function EmptyState({
  title,
  hint,
  action,
  compact = false,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border text-center ${
        compact ? "px-4 py-5" : "px-4 py-8"
      }`}
    >
      <p className="text-sm text-muted-foreground">{title}</p>
      {hint ? <p className="max-w-md text-xs text-muted-foreground">{hint}</p> : null}
      {action}
    </div>
  );
}

export function EmptyAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="board-focusable rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-[var(--board-hover)]"
    >
      {children}
    </button>
  );
}

export function BoardSkeleton() {
  const { t } = useLingui();
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="sr-only">{t`Loading run data…`}</span>
      <div className="h-[160px] animate-pulse board-card" />
      <div className="h-[240px] animate-pulse board-card" />
      <div className="grid gap-4 md:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="h-52 animate-pulse board-card" />
        ))}
      </div>
      <div className="h-[200px] animate-pulse board-card" />
    </div>
  );
}

export function TabError({
  message,
  detail,
  onRetry,
}: {
  message: string;
  /** Raw error text, hidden behind a disclosure for copying into a bug report. */
  detail?: string;
  onRetry?: () => void;
}) {
  const { t } = useLingui();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 board-card p-4 text-sm">
      <div className="min-w-0 flex-1">
        <p role="alert" className="text-destructive">
          {message}
        </p>
        {detail ? (
          <details className="mt-1.5 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none hover:text-foreground">
              {t`View technical details`}
            </summary>
            <code className="mt-1 block max-h-24 overflow-auto rounded-md border border-border p-2 text-[11px] break-words whitespace-pre-wrap select-all">
              {detail}
            </code>
          </details>
        ) : null}
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="board-focusable inline-flex h-8 items-center rounded-lg border border-border px-3 text-xs hover:bg-accent"
        >
          {t`Retry`}
        </button>
      ) : null}
    </div>
  );
}
