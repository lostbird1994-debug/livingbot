import { useLingui } from "@lingui/react/macro";
import type { FeedbackReason, FeedbackSentiment, ThreadMessage } from "@livingbot/contracts";
import { canRateThreadMessage } from "@livingbot/contracts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  toast,
} from "@livingbot/ui-web";
import {
  Copy,
  MoreHorizontal,
  Pencil,
  Reply,
  RotateCcw,
  Share,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { useState } from "react";
import { MessageHoverMetadata } from "../../components/MessageHoverMetadata";
import type { MessageFeedbackHandler } from "../../lib/message-feedback";
import { copyableMessageText } from "../../lib/message-text";
import { copyTurnSnapshot, turnSnapshotTitle } from "../../lib/turn-export";
import { MessageFeedbackPanel } from "./message-feedback-panel";

export function MessageHoverActions({
  message,
  active = false,
  align,
  onReply,
  onFeedback,
  onEdit,
  turnId,
  canRetry = false,
  onRetry,
}: {
  message: ThreadMessage;
  active?: boolean;
  /** The bubble edge the rail hugs, which is also the edge its popovers open from. */
  align: "start" | "end";
  onReply: (message: ThreadMessage) => void;
  onFeedback: MessageFeedbackHandler;
  /** Rewrites this question and starts over from it; only a sent question can be edited. */
  onEdit?: (message: ThreadMessage) => void;
  /** The question that opened this turn, which is what a shared snapshot covers. */
  turnId?: string;
  /** Only the newest turn offers a retry; history keeps no button at all. */
  canRetry?: boolean;
  onRetry?: (message: ThreadMessage) => void | Promise<void>;
}) {
  const { t } = useLingui();
  const [moreOpen, setMoreOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [verdict, setVerdict] = useState<FeedbackSentiment | null>(message.feedback ?? null);
  // What the reader already submitted, so reopening the panel shows it instead of a blank form.
  const [savedFeedback, setSavedFeedback] = useState<{
    reasons: FeedbackReason[];
    note: string;
  }>(() => ({
    reasons: message.feedbackReasons ?? [],
    note: message.feedbackNote ?? "",
  }));

  // A live reply is incomplete; keep its action rail off the changing message, but keep the
  // rail's space so the row does not change height when the reply lands.
  if (active || message.id.startsWith("progress:")) {
    return <MessageHoverMetadata align={align} reserved />;
  }

  /** `null` withdraws the thumbs-up: pressing it again is how a reader takes it back. */
  async function rate(
    sentiment: FeedbackSentiment | null,
    reasons: FeedbackReason[] = [],
    note = "",
  ) {
    // Show the pressed state at once; a click must look answered before the round trip ends.
    const previous = verdict;
    const previousFeedback = savedFeedback;
    setVerdict(sentiment);
    setSubmitting(true);
    try {
      if (await onFeedback(message, sentiment, reasons, note)) {
        setSavedFeedback(
          sentiment === "down" ? { reasons: [...reasons], note } : { reasons: [], note: "" },
        );
        setFeedbackOpen(false);
      } else {
        // A failed submit leaves the panel open and the button as it was.
        setVerdict(previous);
        setSavedFeedback(previousFeedback);
      }
    } finally {
      setSubmitting(false);
    }
  }

  function copyMessage() {
    const text = copyableMessageText(message);
    if (!text || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }

  /** The three ids a bug report or log line needs: what thread, which message, which run. */
  function copyConversationIds() {
    const lines = [`thread: ${message.threadId}`, `message: ${message.id}`];
    if (message.runId) lines.push(`run: ${message.runId}`);
    setMoreOpen(false);
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(lines.join("\n")).then(
      () => toast.success("已复制对话 ID"),
      () => toast.error("复制失败"),
    );
  }

  async function shareTurn() {
    const copied = await copyTurnSnapshot({
      turnId: turnId ?? message.id,
      title: turnSnapshotTitle(message),
    });
    if (copied) toast.success(t`Copied this conversation`);
    else toast.error(t`Copy failed`);
  }

  const iconButtonClass =
    "grid h-11 w-11 place-items-center transition-colors disabled:opacity-40 [@media(hover:hover)_and_(pointer:fine)]:h-7 [@media(hover:hover)_and_(pointer:fine)]:w-7";
  // Exactly one colour class per button: Tailwind resolves these by stylesheet order, not by
  // the order they appear in `class`, so an idle tone left in place would win over the verdict.
  const idleTone = "text-muted-foreground hover:text-foreground";
  /** A chosen verdict fills its icon and keeps it at full contrast, so a click stays visible. */
  const ratedTone = "text-foreground hover:text-foreground";
  /** Red marks the one verdict readers like to see acknowledged; a thumbs-down stays neutral. */
  const likedTone = "text-like hover:text-like";

  // A question is yours to restate: copy it, or edit it and run the turn again from here.
  if (message.role === "user") {
    return (
      <MessageHoverMetadata align={align}>
        <div data-testid="message-hover-actions" className="flex items-center gap-0.5">
          <time
            dateTime={message.createdAt}
            className="mr-1 text-[12px] tabular-nums text-muted-foreground"
          >
            {new Date(message.createdAt).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
          <button
            type="button"
            aria-label={t`Copy`}
            onClick={copyMessage}
            className={`${iconButtonClass} ${idleTone}`}
          >
            <Copy size={15} strokeWidth={1.7} />
          </button>
          {onEdit ? (
            <button
              type="button"
              aria-label={t`Edit`}
              onClick={() => onEdit(message)}
              className={`${iconButtonClass} ${idleTone}`}
            >
              <Pencil size={15} strokeWidth={1.7} />
            </button>
          ) : null}
        </div>
      </MessageHoverMetadata>
    );
  }

  return (
    <MessageHoverMetadata pinned={feedbackOpen || moreOpen} align={align}>
      <div data-testid="message-hover-actions" className="flex items-center gap-0.5">
        <button
          type="button"
          aria-label={t`Copy`}
          onClick={copyMessage}
          className={`${iconButtonClass} ${idleTone}`}
        >
          <Copy size={15} strokeWidth={1.7} />
        </button>
        {canRateThreadMessage(message) ? (
          <>
            <button
              type="button"
              aria-label={t`Helpful`}
              aria-pressed={verdict === "up"}
              disabled={submitting}
              onClick={() => void rate(verdict === "up" ? null : "up")}
              className={`${iconButtonClass} ${verdict === "up" ? likedTone : idleTone}`}
            >
              <ThumbsUp
                size={15}
                strokeWidth={1.7}
                fill={verdict === "up" ? "currentColor" : "none"}
              />
            </button>
            <Popover open={feedbackOpen} onOpenChange={setFeedbackOpen}>
              <PopoverTrigger
                aria-label={t`Not helpful`}
                aria-pressed={verdict === "down"}
                className={`${iconButtonClass} ${verdict === "down" ? ratedTone : `${idleTone} data-[state=open]:text-foreground`}`}
              >
                <ThumbsDown
                  size={15}
                  strokeWidth={1.7}
                  fill={verdict === "down" ? "currentColor" : "none"}
                />
              </PopoverTrigger>
              <PopoverContent
                align={align}
                className="w-72 flex-col gap-0 p-3"
                aria-label={t`Feedback`}
              >
                <MessageFeedbackPanel
                  submitting={submitting}
                  initialReasons={savedFeedback.reasons}
                  initialNote={savedFeedback.note}
                  onSubmit={(reasons, note) => void rate("down", reasons, note)}
                />
              </PopoverContent>
            </Popover>
          </>
        ) : null}
        {canRetry && onRetry ? (
          <button
            type="button"
            aria-label={t`Retry`}
            disabled={retrying}
            onClick={() => {
              setRetrying(true);
              Promise.resolve(onRetry(message)).finally(() => setRetrying(false));
            }}
            className={`${iconButtonClass} ${idleTone}`}
          >
            <RotateCcw size={15} strokeWidth={1.7} className={retrying ? "animate-spin" : ""} />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={t`Share`}
          onClick={() => void shareTurn()}
          className={`${iconButtonClass} ${idleTone}`}
        >
          <Share size={15} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          aria-label={t`Reply`}
          onClick={() => onReply(message)}
          className={`${iconButtonClass} ${idleTone}`}
        >
          <Reply size={15} strokeWidth={1.7} />
        </button>
        <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
          <DropdownMenuTrigger
            aria-label={t`More`}
            className={`${iconButtonClass} ${idleTone} data-[state=open]:text-foreground`}
          >
            <MoreHorizontal size={15} strokeWidth={1.7} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align={align === "end" ? "start" : "end"} className="w-auto min-w-40">
            <DropdownMenuItem onClick={copyConversationIds}>
              <Copy size={14} strokeWidth={1.7} />
              复制对话 ID
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </MessageHoverMetadata>
  );
}
