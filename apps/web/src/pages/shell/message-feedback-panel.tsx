import { Trans, useLingui } from "@lingui/react/macro";
import type { FeedbackReason } from "@livingbot/contracts";
import { FEEDBACK_NOTE_MAX_LENGTH, FEEDBACK_REASON_OPTIONS } from "@livingbot/contracts";
import { Button, Textarea } from "@livingbot/ui-web";
import { useState } from "react";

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
 * The reasons a thumbs-down collects before it counts. Nothing is sent until the reader
 * submits, so a mis-click stays a mis-click; the note is optional and can stand alone.
 * A verdict the reader already left comes back filled in, so it can be corrected or resent.
 */
export function MessageFeedbackPanel({
  submitting,
  initialReasons = [],
  initialNote = "",
  onSubmit,
}: {
  submitting: boolean;
  initialReasons?: readonly FeedbackReason[];
  initialNote?: string;
  onSubmit: (reasons: FeedbackReason[], note: string) => void;
}) {
  const { t } = useLingui();
  const [reasons, setReasons] = useState<FeedbackReason[]>([...initialReasons]);
  const [note, setNote] = useState(initialNote);
  const ready = reasons.length > 0 || note.trim().length > 0;
  // A retired reason already on the verdict keeps its chip so the reader can turn it off.
  const offered: readonly FeedbackReason[] = [
    ...FEEDBACK_REASON_OPTIONS,
    ...reasons.filter((reason) => !OPTIONS.has(reason)),
  ];

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">{t`What went wrong?`}</p>
      <div className="grid grid-cols-2 gap-1.5">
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
              className={`rounded-lg border px-2 py-1.5 text-left text-xs leading-tight transition-colors ${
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
        rows={2}
        aria-label={t`Note`}
        placeholder={t`Or describe it in your own words`}
        className="min-h-0 resize-none text-xs"
      />
      <Button
        size="sm"
        disabled={!ready || submitting}
        onClick={() => onSubmit(reasons, note.trim())}
      >
        <Trans>Submit feedback</Trans>
      </Button>
    </div>
  );
}
