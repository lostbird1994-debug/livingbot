import { t } from "@lingui/core/macro";
import type { ReactNode, Ref } from "react";
import { useEffect, useRef, useState } from "react";

/**
 * Shared shell for fixed workflows shown at the top-right of the chat header (down-vote feedback,
 * dashboard design review, and future ones): the capsule, its dropdown panel, progress steps,
 * wait row with a nudge, collapsible letters and the collapsible execution log. Each workflow
 * brings only its own data feed and the record-specific body.
 */

export type WorkflowTone = "active" | "ok" | "warn";

export const RESEND_AFTER_MS = 90_000;
const COLLAPSED_LOG_LINES = 3;

export function clockTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function shortTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString("zh-CN", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** "Crying | 财务经理" → "Crying" so a cross-Bot label stays readable in the header. */
export function shortBotName(name: string): string {
  return name.split(/\s*[|｜]\s*/)[0] || name;
}

export type WorkflowCapsuleSpec = {
  text: string;
  tone: WorkflowTone;
  ariaLabel: string;
  /** Test id of the capsule button (e.g. feedback-ticket-capsule). */
  testId: string;
  /** Optional data attribute name marking the capsule (e.g. "data-feedback-capsule"). */
  dataAttr?: string;
  attention?: boolean;
};

function capsuleToneClass(tone: WorkflowTone): string {
  return tone === "ok"
    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
    : tone === "warn"
      ? "border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
      : "border-primary/30 bg-primary/5 text-foreground hover:bg-primary/10";
}

/**
 * The header capsule plus its drop-down panel: keeps the capsule in place while the panel is open,
 * closes on an outside pointer press, and returns focus to the capsule after it closes.
 */
export function WorkflowCapsuleDock({
  open,
  onOpenChange,
  capsule,
  onCapsuleClick,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Null when the workflow has nothing to show; the panel can still be open on its own. */
  capsule: WorkflowCapsuleSpec | null;
  onCapsuleClick?: () => void;
  children?: ReactNode;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const capsuleRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
    } else if (wasOpen.current) {
      wasOpen.current = false;
      capsuleRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && wrapperRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    window.addEventListener("pointerdown", onPointer);
    return () => window.removeEventListener("pointerdown", onPointer);
  }, [open, onOpenChange]);

  if (!capsule && !open) return null;

  return (
    <div ref={wrapperRef} className="relative inline-flex">
      {capsule ? (
        <button
          ref={capsuleRef}
          type="button"
          {...(capsule.dataAttr ? { [capsule.dataAttr]: "" } : {})}
          data-testid={capsule.testId}
          aria-label={capsule.ariaLabel}
          aria-expanded={open}
          onClick={() => {
            onCapsuleClick?.();
            onOpenChange(!open);
          }}
          className={`app-no-drag inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors ${capsuleToneClass(capsule.tone)} ${
            capsule.attention ? "ring-2 ring-primary/40 animate-[pulse_1.2s_ease-in-out_3]" : ""
          }`}
        >
          {capsule.tone === "active" ? (
            <span
              aria-hidden="true"
              className="size-2 shrink-0 animate-pulse rounded-full bg-primary"
            />
          ) : (
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${capsule.tone === "ok" ? "bg-emerald-500" : "bg-amber-500"}`}
            />
          )}
          <span className="max-w-56 truncate">{capsule.text}</span>
        </button>
      ) : null}
      {capsule ? (
        <span role="status" aria-live="polite" className="sr-only">
          {capsule.text}
        </span>
      ) : null}
      {open ? children : null}
    </div>
  );
}

/**
 * The panel's dialog shell: focus enters, Esc closes, Tab stays inside, a stale banner appears
 * when the feed is unreachable, chips switch between records and the body scrolls on its own.
 */
export function WorkflowPanelShell({
  ariaLabel,
  testId,
  className,
  title,
  subtitle,
  loaded,
  stale,
  toolbar,
  chips,
  footer,
  onClose,
  bodyRef,
  bodyClassName,
  bodyTestId,
  children,
}: {
  ariaLabel: string;
  testId: string;
  className?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  loaded: boolean;
  stale: boolean;
  /** Fixed area between the header and the scrolling body (tabs, search, back bar). */
  toolbar?: ReactNode;
  chips?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  bodyRef?: Ref<HTMLDivElement>;
  bodyClassName?: string;
  bodyTestId?: string;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const items = [
        ...panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ];
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panelRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      tabIndex={-1}
      data-testid={testId}
      className={`app-no-drag select-text flex max-h-[min(70vh,600px)] flex-col overflow-hidden rounded-xl border border-border bg-background text-xs text-foreground shadow-xl outline-none ${className ?? ""}`}
    >
      <div className="flex items-start justify-between gap-2 border-b border-border px-3.5 py-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          {subtitle !== undefined ? (
            <p className="text-[11px] text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={t`关闭`}
          onClick={onClose}
          className="grid size-8 shrink-0 place-items-center rounded-md text-base text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-11"
        >
          ×
        </button>
      </div>
      {loaded && stale ? (
        <div
          role="status"
          className="border-b border-amber-500/30 bg-amber-500/10 px-3.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
        >
          {t`暂时连不上，正在继续重试…`}
        </div>
      ) : null}
      {toolbar}
      {chips}
      <div
        ref={bodyRef}
        data-testid={bodyTestId}
        className={`flex-1 overflow-y-auto px-3.5 py-3 ${bodyClassName ?? "space-y-3"}`}
      >
        {children}
      </div>
      {footer ? (
        <div className="flex justify-end border-t border-border px-3.5 py-2.5">{footer}</div>
      ) : null}
    </div>
  );
}

/** A pill atom for switching between records in the panel header area. */
export function WorkflowChip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`min-h-8 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
        selected
          ? "border-primary bg-accent text-foreground"
          : "border-border text-muted-foreground hover:bg-accent"
      }`}
    >
      {children}
    </button>
  );
}

/** The record's chip row: one pill per record, scrollable at the top of the panel. */
export function WorkflowChips({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-1 border-b border-border px-3 py-2">{children}</div>;
}

/** The step trail (查证 → 修复 → 验证 → 交付 and other workflow stages). */
export function WorkflowProgress({
  steps,
  current,
  testId,
  ariaLabel,
}: {
  steps: string[];
  /** 0-based index of the current step; steps.length means all done. */
  current: number;
  testId: string;
  ariaLabel: string;
}) {
  return (
    <ol
      aria-label={ariaLabel}
      data-testid={testId}
      className="grid gap-1 rounded-lg border border-border bg-muted/30 p-2"
      style={{ gridTemplateColumns: `repeat(${Math.max(1, steps.length)}, minmax(0, 1fr))` }}
    >
      {steps.map((step, index) => {
        const state = index < current ? "done" : index === current ? "current" : "todo";
        return (
          <li
            key={step}
            aria-current={state === "current" ? "step" : undefined}
            className="flex flex-col items-center gap-1"
          >
            <span
              aria-hidden="true"
              className={`grid size-5 place-items-center rounded-full border text-[10px] font-semibold ${
                state === "done"
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : state === "current"
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground"
              }`}
            >
              {state === "done" ? "✓" : index + 1}
            </span>
            <span
              className={`text-[10px] leading-none ${
                state === "current"
                  ? "font-medium text-foreground"
                  : state === "done"
                    ? "text-emerald-700 dark:text-emerald-300"
                    : "text-muted-foreground"
              }`}
            >
              {step}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Who the workflow is waiting for, plus a nudge button once the wait has gone on too long. */
export function WorkflowWaitBar({
  text,
  showNudge,
  busy,
  onNudge,
}: {
  text: ReactNode;
  showNudge: boolean;
  busy?: boolean;
  onNudge: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
      <span className="min-w-0 text-muted-foreground">{text}</span>
      {showNudge ? (
        <button
          type="button"
          disabled={busy}
          onClick={onNudge}
          aria-label={t`等太久？催一下`}
          className="min-h-8 shrink-0 rounded-md border border-border px-2.5 text-[11px] font-medium hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
        >
          {t`催一下`}
        </button>
      ) : null}
    </div>
  );
}

/** Capsule buttons may sit in a row; this neutral avatar is the fallback when no colour is known. */
export function WorkflowBotDot({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground"
    >
      {name.slice(0, 1) || "?"}
    </span>
  );
}

export type WorkflowLetterItem = {
  id: string;
  fromBotName: string;
  toBotName: string;
  verdict: string;
  subject: string;
  body: string;
  createdAt: number;
};

/** Bot ↔ reviewer correspondence: folded to its header by default, body opens on click. */
export function WorkflowLetters({
  letters,
  heading,
  resetKey,
}: {
  letters: WorkflowLetterItem[];
  heading: ReactNode;
  /** Changing this (the selected record id) folds every letter again. */
  resetKey?: string;
}) {
  const [openLetterId, setOpenLetterId] = useState<string | undefined>();
  useEffect(() => {
    setOpenLetterId(undefined);
  }, [resetKey]);
  if (!letters.length) return null;
  return (
    <section className="space-y-1.5">
      <h3 className="font-medium text-muted-foreground">{heading}</h3>
      {letters.map((letter) => {
        const expanded = openLetterId === letter.id;
        return (
          <article
            key={letter.id}
            className="rounded-lg border border-border bg-card text-card-foreground"
          >
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setOpenLetterId(expanded ? undefined : letter.id)}
              className="flex min-h-10 w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-accent/50"
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 shrink-0 text-[10px] text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`}
              >
                ▸
              </span>
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">
                    {letter.fromBotName}
                    <span className="text-muted-foreground"> → </span>
                    {letter.toBotName}
                  </span>
                  <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {letter.verdict}
                  </span>
                  <span className="ms-auto text-[10px] text-muted-foreground">
                    {clockTime(letter.createdAt)}
                  </span>
                </span>
                {letter.subject ? (
                  <span className="block truncate font-medium">{letter.subject}</span>
                ) : null}
              </span>
            </button>
            {expanded ? (
              <p className="whitespace-pre-wrap border-t border-border px-2.5 py-2 leading-relaxed text-foreground/90">
                {letter.body}
              </p>
            ) : null}
          </article>
        );
      })}
    </section>
  );
}

export type WorkflowLogItem = {
  at: number;
  text: string;
  tone?: "info" | "ok" | "warn";
};

/** The execution log: newest three lines by default, the rest behind an expand button. */
export function WorkflowLog({
  entries,
  resetKey,
  heading,
}: {
  entries: WorkflowLogItem[];
  resetKey?: string;
  heading: ReactNode;
}) {
  const [allOpen, setAllOpen] = useState(false);
  useEffect(() => {
    setAllOpen(false);
  }, [resetKey]);
  if (!entries.length) return null;
  const visible = allOpen ? entries : entries.slice(-COLLAPSED_LOG_LINES);
  const hiddenCount = entries.length - COLLAPSED_LOG_LINES;
  return (
    <section className="space-y-1">
      <h3 className="font-medium text-muted-foreground">{heading}</h3>
      <ol className="space-y-1">
        {visible.map((entry, index) => (
          <li key={index} className="flex items-start gap-2">
            <span
              aria-hidden="true"
              className={`mt-1.5 size-1.5 shrink-0 rounded-full ${
                entry.tone === "ok"
                  ? "bg-emerald-500"
                  : entry.tone === "warn"
                    ? "bg-amber-500"
                    : "bg-muted-foreground/50"
              }`}
            />
            <span className="min-w-0 flex-1 leading-snug">{entry.text}</span>
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
              {clockTime(entry.at)}
            </span>
          </li>
        ))}
      </ol>
      {hiddenCount > 0 ? (
        <button
          type="button"
          aria-expanded={allOpen}
          onClick={() => setAllOpen((current) => !current)}
          className="min-h-8 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {allOpen ? t`收起` : t`展开全部（共 ${entries.length} 条）`}
        </button>
      ) : null}
    </section>
  );
}
