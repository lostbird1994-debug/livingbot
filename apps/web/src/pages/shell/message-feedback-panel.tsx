import { Trans } from "@lingui/react/macro";
import type { FeedbackReason } from "@livingbot/contracts";
import { FEEDBACK_NOTE_MAX_LENGTH, FEEDBACK_REASON_OPTIONS } from "@livingbot/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Textarea,
} from "@livingbot/ui-web";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

/** The four choices that cover most down votes; the rest wait behind "更多原因". */
const PRIMARY: readonly FeedbackReason[] = [
  "misunderstood_question",
  "vague_answer",
  "too_slow",
  "other",
];
const PRIMARY_SET: ReadonlySet<FeedbackReason> = new Set(PRIMARY);

/** Reads as the reader's own words; the row keeps the stable code behind it. */
function reasonLabel(reason: FeedbackReason) {
  switch (reason) {
    case "misunderstood_question":
      return <Trans>Misunderstood my question</Trans>;
    case "wrong_context":
      return <Trans>Wrong context</Trans>;
    case "vague_answer":
      return <Trans>Vague or unspecific</Trans>;
    case "unprofessional":
      return <Trans>Unprofessional</Trans>;
    case "too_slow":
      return <Trans>Too slow</Trans>;
    case "repeated_mistake":
      return <Trans>Repeats mistakes</Trans>;
    case "forgot":
      return <Trans>Forgets earlier context</Trans>;
    // Retired choices stay readable on a verdict saved before they were removed.
    case "code_error":
      return <Trans>Wrong code</Trans>;
    case "code_format":
      return <Trans>Code formatting</Trans>;
    case "other":
      return <Trans>Something else</Trans>;
  }
}

function ReasonChip({
  active,
  onToggle,
  children,
}: {
  active: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onToggle}
      className={`min-h-10 rounded-lg border px-3 py-2 text-left text-sm leading-tight transition-colors ${
        active
          ? "border-primary bg-accent text-foreground"
          : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * The reasons a thumbs-down collects before it is sent. A deliberate dialog so the reader
 * knows the feedback starts a real follow-up; nothing is sent until they submit, and a
 * verdict they already left comes back filled in to be corrected.
 */
export function MessageFeedbackDialog({
  open,
  onOpenChange,
  submitting,
  submitError,
  initialReasons = [],
  initialNote = "",
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  submitting: boolean;
  /** Shown inside the dialog so a failed submit never leaks into the composer's error line. */
  submitError?: string;
  initialReasons?: readonly FeedbackReason[];
  initialNote?: string;
  onSubmit: (reasons: FeedbackReason[], note: string) => void;
}) {
  const [reasons, setReasons] = useState<FeedbackReason[]>([...initialReasons]);
  const [note, setNote] = useState(initialNote);
  const [showMore, setShowMore] = useState(false);
  useEffect(() => {
    if (!open) return;
    setReasons([...initialReasons]);
    setNote(initialNote);
    setShowMore(false);
    // Only reset when the dialog opens, so typing is never wiped by a parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const ready = reasons.length > 0 || note.trim().length > 0;
  const toggle = (reason: FeedbackReason) =>
    setReasons((current) =>
      current.includes(reason) ? current.filter((item) => item !== reason) : [...current, reason],
    );
  // A retired or secondary reason already on the verdict keeps its chip so the reader can turn it off.
  const selectedExtra = reasons.filter((reason) => !PRIMARY_SET.has(reason));
  const extraChoices = FEEDBACK_REASON_OPTIONS.filter(
    (reason) => !PRIMARY_SET.has(reason) && !reasons.includes(reason),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <Trans>这条回复哪里不满意？</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>选原因或写一句说明，提交后这个 Bot 会查证处理，进度看顶栏右侧。</Trans>
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2">
            {PRIMARY.map((reason) => (
              <ReasonChip
                key={reason}
                active={reasons.includes(reason)}
                onToggle={() => toggle(reason)}
              >
                {reasonLabel(reason)}
              </ReasonChip>
            ))}
          </div>
          {selectedExtra.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {selectedExtra.map((reason) => (
                <ReasonChip key={reason} active onToggle={() => toggle(reason)}>
                  {reasonLabel(reason)}
                </ReasonChip>
              ))}
            </div>
          ) : null}
          {extraChoices.length > 0 ? (
            <div>
              <button
                type="button"
                aria-expanded={showMore}
                onClick={() => setShowMore((current) => !current)}
                className="min-h-8 rounded-md px-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                {showMore ? <Trans>收起更多原因</Trans> : <Trans>更多原因</Trans>}
              </button>
              {showMore ? (
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  {extraChoices.map((reason) => (
                    <ReasonChip key={reason} active={false} onToggle={() => toggle(reason)}>
                      {reasonLabel(reason)}
                    </ReasonChip>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          <Textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={FEEDBACK_NOTE_MAX_LENGTH}
            rows={3}
            aria-label="补充说明"
            placeholder="也可以用自己的话描述哪里不对（选填）"
            className="min-h-0 resize-none text-sm"
          />
          {submitError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs text-destructive"
            >
              <span className="min-w-0 flex-1 break-words">{submitError}</span>
              <button
                type="button"
                disabled={!ready || submitting}
                onClick={() => onSubmit(reasons, note.trim())}
                className="min-h-8 shrink-0 rounded-md px-2 font-medium underline underline-offset-2 disabled:opacity-40"
              >
                <Trans>重试</Trans>
              </button>
            </div>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-3">
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            <Trans>取消</Trans>
          </Button>
          <Button
            type="button"
            aria-busy={submitting}
            disabled={!ready || submitting}
            onClick={() => onSubmit(reasons, note.trim())}
          >
            {submitting ? <Trans>提交中…</Trans> : <Trans>提交反馈</Trans>}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
