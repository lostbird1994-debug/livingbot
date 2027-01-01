import { Trans, useLingui } from "@lingui/react/macro";
import type {
  FeedbackIntent,
  FeedbackReason,
  FeedbackSentiment,
  ThreadMessage,
} from "@livingbot/contracts";
import { canRateThreadMessage } from "@livingbot/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "@livingbot/ui-web";
import {
  ChevronDown,
  Copy,
  Download,
  MoreHorizontal,
  Pencil,
  Reply,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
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
  onPraised,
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
  /** A plain praise landed: the Bot's avatar plays a short happy moment. */
  onPraised?: () => void;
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
  const [intent, setIntent] = useState<FeedbackIntent | undefined>(() =>
    message.feedback === "up" ? (message.feedbackIntent ?? "praise") : undefined,
  );
  const [upvoteOpen, setUpvoteOpen] = useState(false);
  const [preferenceOpen, setPreferenceOpen] = useState(false);
  const [preferenceNote, setPreferenceNote] = useState(() =>
    message.feedbackIntent === "preference" ? (message.feedbackNote ?? "") : "",
  );
  const [upvoteBusy, setUpvoteBusy] = useState(false);
  const [methodConfirmOpen, setMethodConfirmOpen] = useState(false);
  const helpfulRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const preferenceInputRef = useRef<HTMLInputElement>(null);
  const autoCloseRef = useRef<number | null>(null);

  function clearAutoClose() {
    if (autoCloseRef.current !== null) {
      window.clearTimeout(autoCloseRef.current);
      autoCloseRef.current = null;
    }
  }

  function closeUpvoteOptions(refocus: boolean) {
    clearAutoClose();
    setUpvoteOpen(false);
    setPreferenceOpen(false);
    if (refocus) helpfulRef.current?.focus();
  }

  // Opening "记成偏好" puts the cursor straight into the note field.
  useEffect(() => {
    if (preferenceOpen) preferenceInputRef.current?.focus();
  }, [preferenceOpen]);

  // The optional strip fades out on its own when left alone; typing a note keeps it open.
  useEffect(() => {
    if (!upvoteOpen || preferenceOpen) return;
    autoCloseRef.current = window.setTimeout(() => setUpvoteOpen(false), 8000);
    return () => {
      if (autoCloseRef.current !== null) {
        window.clearTimeout(autoCloseRef.current);
        autoCloseRef.current = null;
      }
    };
  }, [upvoteOpen, preferenceOpen]);

  // A press anywhere else or Esc dismisses the strip without taking the up vote back.
  useEffect(() => {
    if (!upvoteOpen) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || helpfulRef.current?.contains(target)) return;
      closeUpvoteOptions(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeUpvoteOptions(true);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [upvoteOpen]);

  // A live reply is incomplete; keep its action rail off the changing message, but keep the
  // rail's space so the row does not change height when the reply lands.
  if (active || message.id.startsWith("progress:")) {
    return <MessageHoverMetadata align={align} reserved />;
  }

  function submitFeedback(
    sentiment: FeedbackSentiment | null,
    reasons: FeedbackReason[],
    note: string,
    nextIntent?: FeedbackIntent,
  ) {
    return nextIntent === undefined
      ? onFeedback(message, sentiment, reasons, note)
      : onFeedback(message, sentiment, reasons, note, nextIntent);
  }

  /** `null` withdraws a verdict: pressing a lit thumb again is how a reader takes it back. */
  async function rate(
    sentiment: FeedbackSentiment | null,
    reasons: FeedbackReason[] = [],
    note = "",
    nextIntent?: FeedbackIntent,
  ): Promise<boolean> {
    // Show the pressed state at once; a click must look answered before the round trip ends.
    const previous = verdict;
    const previousFeedback = savedFeedback;
    const previousIntent = intent;
    setVerdict(sentiment);
    setFeedbackError(undefined);
    setSubmitting(true);
    try {
      const result = await submitFeedback(sentiment, reasons, note, nextIntent);
      if (result.ok) {
        if (sentiment === "down") {
          setSavedFeedback({ reasons: [...reasons], note });
          setIntent(undefined);
          setPreferenceNote("");
        } else if (sentiment === "up") {
          const chosen = nextIntent ?? "praise";
          setSavedFeedback({ reasons: [], note: chosen === "preference" ? note : "" });
          setIntent(chosen);
          if (chosen === "preference") setPreferenceNote(note);
        } else if (!(previous === "down")) {
          // Taking a down vote back keeps its reasons around; pointing it down again starts from them.
          setSavedFeedback({ reasons: [], note: "" });
          setIntent(undefined);
          setPreferenceNote("");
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
        } else if (previous === "up" && sentiment === null) {
          toast.success(t`已取消点赞`);
        }
        return true;
      }
      // A failed submit leaves the panel open with the reason in place, never the composer's error line.
      setVerdict(previous);
      setSavedFeedback(previousFeedback);
      setIntent(previousIntent);
      setFeedbackError(result.error || t`Could not save feedback`);
      return false;
    } catch (error) {
      setVerdict(previous);
      setSavedFeedback(previousFeedback);
      setIntent(previousIntent);
      setFeedbackError(error instanceof Error ? error.message : t`Could not save feedback`);
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  async function pressHelpful() {
    if (verdict === "up") {
      closeUpvoteOptions(false);
      void rate(null);
      return;
    }
    const previousWasDown = verdict === "down";
    const ok = await rate("up");
    if (!ok) return;
    setPreferenceOpen(false);
    setPreferenceNote("");
    setUpvoteOpen(true);
    if (!previousWasDown) onPraised?.();
  }

  function chooseMethod() {
    if (upvoteBusy || submitting) return;
    // Asking before a background tidy-up starts: the dialog confirms what gets turned into a skill.
    closeUpvoteOptions(false);
    setFeedbackError(undefined);
    setMethodConfirmOpen(true);
  }

  async function confirmMethod() {
    if (upvoteBusy || submitting) return;
    setUpvoteBusy(true);
    try {
      const ok = await rate("up", [], "", "method");
      if (ok) {
        setMethodConfirmOpen(false);
        toast(t`正在把这次的做法整理成技能…`);
      }
    } finally {
      setUpvoteBusy(false);
    }
  }

  function choosePreference() {
    setPreferenceOpen(true);
    setPreferenceNote(savedFeedback.note);
    clearAutoClose();
  }

  async function savePreference() {
    if (upvoteBusy || submitting) return;
    setUpvoteBusy(true);
    try {
      const ok = await rate("up", [], preferenceNote.trim(), "preference");
      if (ok) closeUpvoteOptions(true);
    } finally {
      setUpvoteBusy(false);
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
      <MessageHoverMetadata pinned={feedbackOpen || moreOpen || upvoteOpen} align={align}>
        <div
          data-testid="message-hover-actions"
          className="relative flex items-center gap-0.5"
          onPointerEnter={() => {
            if (upvoteOpen) clearAutoClose();
          }}
          onPointerLeave={() => {
            if (upvoteOpen && !preferenceOpen) {
              clearAutoClose();
              autoCloseRef.current = window.setTimeout(() => setUpvoteOpen(false), 8000);
            }
          }}
        >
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
                ref={helpfulRef}
                type="button"
                aria-label={t`Helpful`}
                aria-pressed={verdict === "up"}
                aria-expanded={verdict === "up" ? upvoteOpen : undefined}
                disabled={submitting}
                onClick={() => void pressHelpful()}
                className={`${iconButtonClass} ${verdict === "up" ? likedTone : idleTone}`}
              >
                <ThumbsUp
                  size={15}
                  strokeWidth={1.7}
                  fill={verdict === "up" ? "currentColor" : "none"}
                />
              </button>
              {verdict === "up" ? (
                <button
                  type="button"
                  aria-label={t`更多点赞选项`}
                  aria-expanded={upvoteOpen}
                  aria-haspopup="dialog"
                  aria-pressed={upvoteOpen}
                  disabled={submitting}
                  onClick={() => {
                    if (upvoteOpen) {
                      closeUpvoteOptions(true);
                    } else {
                      setPreferenceOpen(intent === "preference");
                      setPreferenceNote(savedFeedback.note);
                      setUpvoteOpen(true);
                    }
                  }}
                  className={`${iconButtonClass} ${idleTone}`}
                >
                  <ChevronDown size={13} strokeWidth={1.8} />
                </button>
              ) : null}
              <button
                type="button"
                aria-label={verdict === "down" ? t`撤回点踩` : t`Not helpful`}
                aria-pressed={verdict === "down"}
                disabled={submitting}
                onClick={() => {
                  if (verdict === "down") {
                    void rate(null);
                  } else {
                    closeUpvoteOptions(false);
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
          {upvoteOpen && verdict === "up" ? (
            <div
              ref={popoverRef}
              role="dialog"
              aria-label={t`这次点赞想让它记住什么`}
              data-testid="upvote-options"
              onPointerEnter={clearAutoClose}
              onFocus={clearAutoClose}
              className="absolute left-0 top-full z-30 mt-1 w-[min(300px,calc(100vw-2rem))] rounded-xl border border-border bg-popover p-2 text-xs text-popover-foreground shadow-lg"
            >
              <div className="mb-1 flex items-center justify-between gap-2 pl-1.5">
                <span className="text-[11px] text-muted-foreground">
                  <Trans>这次点赞想让它记住什么？</Trans>
                </span>
                <button
                  type="button"
                  aria-label={t`关闭点赞选项`}
                  onClick={() => closeUpvoteOptions(true)}
                  className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-11"
                >
                  <X size={12} strokeWidth={1.8} />
                </button>
              </div>
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  aria-pressed={intent === "method"}
                  disabled={upvoteBusy || submitting}
                  onClick={() => void chooseMethod()}
                  className={`flex w-full flex-col items-start gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors disabled:opacity-50 pointer-coarse:min-h-11 ${
                    intent === "method"
                      ? "bg-accent text-foreground"
                      : "hover:bg-accent hover:text-foreground"
                  }`}
                >
                  <span className="text-xs font-medium">
                    <Trans>存成技能</Trans>
                  </span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    <Trans>把这次的做法整理成技能，以后遇到类似的事照着做</Trans>
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={intent === "preference"}
                  aria-expanded={preferenceOpen}
                  disabled={upvoteBusy || submitting}
                  onClick={choosePreference}
                  className={`flex w-full flex-col items-start gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors disabled:opacity-50 pointer-coarse:min-h-11 ${
                    intent === "preference"
                      ? "bg-accent text-foreground"
                      : "hover:bg-accent hover:text-foreground"
                  }`}
                >
                  <span className="text-xs font-medium">
                    <Trans>记成偏好</Trans>
                  </span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    <Trans>记住我喜欢你这样，只影响它以后对我的方式，不会写成技能</Trans>
                  </span>
                </button>
              </div>
              {preferenceOpen ? (
                <div className="mt-1.5 space-y-1.5 border-t border-border pt-1.5">
                  <input
                    type="text"
                    value={preferenceNote}
                    maxLength={2000}
                    ref={preferenceInputRef}
                    aria-label={t`它刚才哪里戳中了你`}
                    placeholder={t`它刚才哪里戳中了你？比如：这种贫嘴、先给结论再解释……`}
                    onChange={(event) => setPreferenceNote(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void savePreference();
                      }
                    }}
                    className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={upvoteBusy || submitting}
                      onClick={() => {
                        setPreferenceOpen(false);
                        clearAutoClose();
                      }}
                      className="min-h-8 rounded-lg px-2.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50 pointer-coarse:min-h-11"
                    >
                      <Trans>取消</Trans>
                    </button>
                    <button
                      type="button"
                      disabled={upvoteBusy || submitting}
                      onClick={() => void savePreference()}
                      className="min-h-8 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 pointer-coarse:min-h-11"
                    >
                      <Trans>记下</Trans>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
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
      <Dialog
        open={methodConfirmOpen}
        onOpenChange={(next) => {
          if (upvoteBusy) return;
          setMethodConfirmOpen(next);
        }}
      >
        <DialogContent className="sm:max-w-md" data-testid="method-confirm-dialog">
          <DialogHeader>
            <DialogTitle>
              <Trans>把这条回复存成技能？</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>
                它会总结这条回复里做对的做法，写成一个以后遇到类似情况可以照着做的技能；已有类似技能时会合并进去。整理在后台进行，完成后可在「反馈记录
                → 赞过的」查看或撤销。
              </Trans>
            </DialogDescription>
          </DialogHeader>
          <blockquote className="line-clamp-4 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            {copyableMessageText(message)}
          </blockquote>
          {feedbackError ? (
            <p role="alert" className="text-xs text-destructive">
              {feedbackError}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <Button
              type="button"
              variant="ghost"
              disabled={upvoteBusy || submitting}
              onClick={() => setMethodConfirmOpen(false)}
            >
              <Trans>取消</Trans>
            </Button>
            <Button
              type="button"
              aria-busy={upvoteBusy || submitting}
              disabled={upvoteBusy || submitting}
              onClick={() => void confirmMethod()}
            >
              <Trans>存成技能</Trans>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
