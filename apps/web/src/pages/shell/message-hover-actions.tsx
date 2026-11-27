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
} from "@livingbot/ui-web";
import { Copy, MessageSquareDot, MoreHorizontal, Reply, ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { MessageHoverMetadata } from "../../components/MessageHoverMetadata";
import type { MessageFeedbackHandler } from "../../lib/message-feedback";
import { copyableMessageText } from "../../lib/message-text";
import { MessageFeedbackPanel } from "./message-feedback-panel";

export function MessageHoverActions({
  message,
  active = false,
  side,
  onReply,
  onMarkUnread,
  markedUnread = false,
  onFeedback,
}: {
  message: ThreadMessage;
  active?: boolean;
  side: "start" | "end";
  onReply: (message: ThreadMessage) => void;
  onMarkUnread: (message: ThreadMessage) => void;
  markedUnread?: boolean;
  onFeedback: MessageFeedbackHandler;
}) {
  const { t } = useLingui();
  const [moreOpen, setMoreOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [verdict, setVerdict] = useState<FeedbackSentiment | null>(null);

  // A live reply is incomplete; keep its action rail off the changing message.
  if (active || message.id.startsWith("progress:")) return null;

  async function rate(sentiment: FeedbackSentiment, reasons: FeedbackReason[] = [], note = "") {
    setSubmitting(true);
    try {
      // Only a saved verdict becomes the shown one; a failed submit leaves the panel open.
      if (await onFeedback(message, sentiment, reasons, note)) {
        setVerdict(sentiment);
        setFeedbackOpen(false);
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

  const iconButtonClass =
    "grid h-11 w-11 place-items-center text-muted-foreground transition-colors hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:h-7 [@media(hover:hover)_and_(pointer:fine)]:w-7";

  return (
    <MessageHoverMetadata
      pinned={moreOpen || feedbackOpen}
      side={side}
      inline={message.role === "bot"}
    >
      <div data-testid="message-hover-actions" className="flex items-center gap-0.5">
        {canRateThreadMessage(message) ? (
          <>
            <button
              type="button"
              aria-label={t`Helpful`}
              aria-pressed={verdict === "up"}
              disabled={submitting}
              onClick={() => void rate("up")}
              className={`${iconButtonClass} ${verdict === "up" ? "text-foreground" : ""}`}
            >
              <ThumbsUp size={15} strokeWidth={1.7} />
            </button>
            <Popover open={feedbackOpen} onOpenChange={setFeedbackOpen}>
              <PopoverTrigger
                aria-label={t`Not helpful`}
                aria-pressed={verdict === "down"}
                className={`${iconButtonClass} ${verdict === "down" ? "text-foreground" : ""}`}
              >
                <ThumbsDown size={15} strokeWidth={1.7} />
              </PopoverTrigger>
              <PopoverContent
                align={side === "end" ? "start" : "end"}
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
        <button
          type="button"
          aria-label={t`Reply`}
          onClick={() => onReply(message)}
          className={iconButtonClass}
        >
          <Reply size={15} strokeWidth={1.7} />
        </button>
        <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
          <DropdownMenuTrigger aria-label={t`More`} className={iconButtonClass}>
            <MoreHorizontal size={15} strokeWidth={1.7} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align={side === "end" ? "start" : "end"} className="w-auto">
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
            <DropdownMenuItem onClick={copyMessage}>
              <Copy size={14} strokeWidth={1.7} />
              <Trans>Copy</Trans>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </MessageHoverMetadata>
  );
}
