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
import { useEffect, useState } from "react";

const OPTIONS: ReadonlySet<FeedbackReason> = new Set(FEEDBACK_REASON_OPTIONS);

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

/**
 * The reasons a thumbs-down collects before it is sent. A deliberate dialog so the reader
 * knows the feedback starts a real follow-up; nothing is sent until they submit, and a
 * verdict they already left comes back filled in to be corrected.
 */
export function MessageFeedbackDialog({
  open,
  onOpenChange,
  submitting,
  initialReasons = [],
  initialNote = "",
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  submitting: boolean;
  initialReasons?: readonly FeedbackReason[];
  initialNote?: string;
  onSubmit: (reasons: FeedbackReason[], note: string) => void;
}) {
  const [reasons, setReasons] = useState<FeedbackReason[]>([...initialReasons]);
  const [note, setNote] = useState(initialNote);
  useEffect(() => {
    if (!open) return;
    setReasons([...initialReasons]);
    setNote(initialNote);
    // Only reset when the dialog opens, so typing is never wiped by a parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const ready = reasons.length > 0 || note.trim().length > 0;
  // A retired reason already on the verdict keeps its chip so the reader can turn it off.
  const offered: readonly FeedbackReason[] = [
    ...FEEDBACK_REASON_OPTIONS,
    ...reasons.filter((reason) => !OPTIONS.has(reason)),
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>这条回复哪里不满意？</DialogTitle>
          <DialogDescription>
            选原因或写一句补充说明（至少填一项）。提交后会由该 Bot
            提出修复方案，经超级管理员复核后修复并验证，进度和结果可在顶栏的反馈悬浮窗查看。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2">
            {offered.map((reason) => {
              const active = reasons.includes(reason);
              return (
                <button
                  key={reason}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    setReasons((current) =>
                      active ? current.filter((item) => item !== reason) : [...current, reason],
                    )
                  }
                  className={`rounded-lg border px-3 py-2 text-left text-sm leading-tight transition-colors ${
                    active
                      ? "border-primary bg-accent text-foreground"
                      : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {reasonLabel(reason)}
                </button>
              );
            })}
          </div>
          <Textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={FEEDBACK_NOTE_MAX_LENGTH}
            rows={3}
            aria-label="补充说明"
            placeholder="也可以用自己的话描述哪里不对（选填）"
            className="min-h-0 resize-none text-sm"
          />
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            aria-busy={submitting}
            disabled={!ready || submitting}
            onClick={() => onSubmit(reasons, note.trim())}
          >
            提交反馈
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
