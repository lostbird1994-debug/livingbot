import { useLingui } from "@lingui/react/macro";
import type { FeedbackReason, FeedbackSentiment, ThreadMessage } from "@livingbot/contracts";
import { canRateThreadMessage } from "@livingbot/contracts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "@livingbot/ui-web";
import {
  Copy,
  Download,
  MoreHorizontal,
  Pencil,
  Reply,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import type { CSSProperties } from "react";
import { useState } from "react";
import { noteFeedbackSubmitted, noteFeedbackWithdrawn } from "../../components/feedback-tickets";
import { MessageHoverMetadata } from "../../components/MessageHoverMetadata";
import type { MessageFeedbackHandler } from "../../lib/message-feedback";
import { copyableMessageText } from "../../lib/message-text";
import { downloadTurnSnapshot, turnSnapshotTitle } from "../../lib/turn-export";
import { MessageFeedbackDialog } from "./message-feedback-panel";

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
  const [feedbackError, setFeedbackError] = useState<string | undefined>();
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

  /** `null` withdraws a verdict: pressing a lit thumb again is how a reader takes it back. */
  async function rate(
    sentiment: FeedbackSentiment | null,
    reasons: FeedbackReason[] = [],
    note = "",
  ) {
    // Show the pressed state at once; a click must look answered before the round trip ends.
    const previous = verdict;
    const previousFeedback = savedFeedback;
    setVerdict(sentiment);
    setFeedbackError(undefined);
    setSubmitting(true);
    try {
      const result = await onFeedback(message, sentiment, reasons, note);
      if (result.ok) {
        if (sentiment === "down") {
          setSavedFeedback({ reasons: [...reasons], note });
        } else if (!(sentiment === null && previous === "down")) {
          // Taking a down vote back keeps its reasons around; pointing it down again starts from them.
          setSavedFeedback({ reasons: [], note: "" });
        }
        setFeedbackOpen(false);
        if (sentiment === "down") {
          // Confirm at once: the capsule appears without waiting for the next poll.
          noteFeedbackSubmitted(message.id, reasons, note);
          toast.success(t`已提交，Bot 开始处理`);
        } else if (previous === "down") {
          // Changing or taking back a down vote also stops the ticket it opened.
          noteFeedbackWithdrawn(message.id);
          if (sentiment === null) toast.success(t`已撤回点踩，处理已停止`);
        }
      } else {
        // A failed submit leaves the panel open with the reason in place, never the composer's error line.
        setVerdict(previous);
        setSavedFeedback(previousFeedback);
        setFeedbackError(result.error || t`Could not save feedback`);
      }
    } catch (error) {
      setVerdict(previous);
      setSavedFeedback(previousFeedback);
      setFeedbackError(error instanceof Error ? error.message : t`Could not save feedback`);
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

  function exportTurn() {
    setMoreOpen(false);
    const saved = downloadTurnSnapshot({
      turnId: turnId ?? message.id,
      title: turnSnapshotTitle(message),
    });
    if (saved) toast.success("已导出本轮为网页文件");
    else toast.error("导出失败");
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
    <>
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
              <button
                type="button"
                aria-label={verdict === "down" ? t`撤回点踩` : t`Not helpful`}
                aria-pressed={verdict === "down"}
                disabled={submitting}
                onClick={() => {
                  if (verdict === "down") {
                    void rate(null);
                  } else {
                    setFeedbackError(undefined);
                    setFeedbackOpen(true);
                  }
                }}
                className={`${iconButtonClass} ${verdict === "down" ? ratedTone : idleTone}`}
              >
                <ThumbsDown
                  size={15}
                  strokeWidth={1.7}
                  fill={verdict === "down" ? "currentColor" : "none"}
                />
              </button>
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
            aria-label={t`Reply`}
            onClick={() => onReply(message)}
            className={`${iconButtonClass} ${idleTone}`}
          >
            <Reply size={15} strokeWidth={1.7} />
          </button>
          <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
            <DropdownMenuTrigger
              aria-label={t`More`}
              className={`${iconButtonClass} ${idleTone} data-[popup-open]:text-foreground`}
            >
              <MoreHorizontal size={15} strokeWidth={1.7} />
            </DropdownMenuTrigger>
            {/* Lighter than the shared menu surface: it grows out of the quiet icon rail, so a
                heavy card floating over the transcript would read as abrupt. */}
            <DropdownMenuContent
              align={align === "end" ? "start" : "end"}
              sideOffset={4}
              style={
                {
                  "--tw-enter-scale": "0.98",
                  "--tw-enter-translate-y": "-4px",
                } as CSSProperties
              }
              className="w-auto min-w-40 rounded-xl p-1.5 shadow-[0_10px_28px_-10px_rgba(0,0,0,0.16),0_2px_6px_-2px_rgba(0,0,0,0.05)] ring-foreground/8 duration-150 ease-out"
            >
              <DropdownMenuItem
                onClick={exportTurn}
                className="gap-2 rounded-lg px-2 py-1.5 text-[13px]"
              >
                <Download size={14} strokeWidth={1.7} className="size-3.5 text-muted-foreground" />
                导出本轮为网页文件
              </DropdownMenuItem>
              <DropdownMenuSeparator className="mx-0 my-1 bg-border/60" />
              <DropdownMenuItem
                onClick={copyConversationIds}
                className="gap-2 rounded-lg px-2 py-1.5 text-[13px]"
              >
                <Copy size={14} strokeWidth={1.7} className="size-3.5 text-muted-foreground" />
                复制对话 ID
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </MessageHoverMetadata>
      <MessageFeedbackDialog
        open={feedbackOpen}
        onOpenChange={(next) => {
          if (next) setFeedbackError(undefined);
          setFeedbackOpen(next);
        }}
        submitting={submitting}
        submitError={feedbackError}
        initialReasons={savedFeedback.reasons}
        initialNote={savedFeedback.note}
        onSubmit={(reasons, note) => void rate("down", reasons, note)}
      />
    </>
  );
}
