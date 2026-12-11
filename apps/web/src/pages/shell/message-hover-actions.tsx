import { Trans, useLingui } from "@lingui/react/macro";
import type { FeedbackReason, FeedbackSentiment, ThreadMessage } from "@livingbot/contracts";
import { canRateThreadMessage } from "@livingbot/contracts";
import { canMarkMessageUnread } from "@livingbot/core";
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
  MessageSquareDot,
  MoreHorizontal,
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
  onMarkUnread,
  markedUnread = false,
  onFeedback,
  turnId,
  canRetry = false,
  onRetry,
}: {
  message: ThreadMessage;
  active?: boolean;
  /** The bubble edge the rail hugs, which is also the edge its menus open from. */
  align: "start" | "end";
  onReply: (message: ThreadMessage) => void;
  onMarkUnread: (message: ThreadMessage) => void;
  markedUnread?: boolean;
  onFeedback: MessageFeedbackHandler;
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

  // A live reply is incomplete; keep its action rail off the changing message.
  if (active || message.id.startsWith("progress:")) return null;

  /** `null` withdraws the thumbs-up: pressing it again is how a reader takes it back. */
  async function rate(
    sentiment: FeedbackSentiment | null,
    reasons: FeedbackReason[] = [],
    note = "",
  ) {
    // Show the pressed state at once; a click must look answered before the round trip ends.
    const previous = verdict;
    setVerdict(sentiment);
    setSubmitting(true);
    try {
      if (await onFeedback(message, sentiment, reasons, note)) {
        setFeedbackOpen(false);
      } else {
        // A failed submit leaves the panel open and the button as it was.
        setVerdict(previous);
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

  function copyTurnId() {
    const lines = [`thread: ${message.threadId}`, `message: ${message.id}`];
    if (message.runId) lines.push(`run: ${message.runId}`);
    setMoreOpen(false);
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(lines.join("\n")).then(
      () => toast.success(t`Conversation ID copied`),
      () => undefined,
    );
  }

  async function shareTurn() {
    setMoreOpen(false);
    const copied = await copyTurnSnapshot({
      turnId: turnId ?? message.id,
      title: turnSnapshotTitle(message),
    });
    if (copied) toast.success(t`Single-file app copied`);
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

  return (
    <MessageHoverMetadata pinned={moreOpen || feedbackOpen} align={align}>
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
            className={`${iconButtonClass} ${idleTone}`}
          >
            <MoreHorizontal size={15} strokeWidth={1.7} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align={align} className="w-auto">
            <DropdownMenuItem
              onClick={() => {
                setMoreOpen(false);
                onReply(message);
              }}
            >
              <Reply size={14} strokeWidth={1.7} />
              <Trans>Reply</Trans>
            </DropdownMenuItem>
            {canMarkMessageUnread(message) && !markedUnread ? (
              <DropdownMenuItem
                onClick={() => {
                  setMoreOpen(false);
                  onMarkUnread(message);
                }}
              >
                <MessageSquareDot size={14} strokeWidth={1.7} />
                <Trans>Mark as unread</Trans>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={copyTurnId}>
              <Copy size={14} strokeWidth={1.7} />
              <Trans>Copy conversation ID</Trans>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </MessageHoverMetadata>
  );
}
