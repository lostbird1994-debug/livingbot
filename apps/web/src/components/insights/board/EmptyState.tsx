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
      {hint ? <p className="max-w-md text-[11px] text-faint-foreground">{hint}</p> : null}
      {action}
    </div>
  );
}

export function BoardSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="sr-only">正在加载运行数据…</span>
      <div className="h-[92px] animate-pulse rounded-2xl border border-border bg-card" />
      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <div className="h-64 animate-pulse rounded-2xl border border-border bg-card" />
        <div className="h-64 animate-pulse rounded-2xl border border-border bg-card" />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <div
            key={index}
            className="h-44 animate-pulse rounded-2xl border border-border bg-card"
          />
        ))}
      </div>
    </div>
  );
}

export function TabError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4 text-sm">
      <p role="alert" className="text-destructive">
        {message}
      </p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="board-focusable inline-flex h-8 items-center rounded-lg border border-border px-3 text-xs hover:bg-accent"
        >
          重试
        </button>
      ) : null}
    </div>
  );
}
