import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import type { BotAvatarSet, LoginFieldInput, ThreadMessage } from "@livingbot/contracts";
import type { ChildBotBlock, FoldedTranscript } from "@livingbot/core";
import {
  expandPeerReplies,
  groupVoiceChats,
  isPeerReceiptBlocks,
  liveActivityLine,
  liveMessageComposing,
  peerExchangeLines,
  projectBotMentions,
  timeSeparatorIds,
  unreadDividerMessageId,
  voiceChatHoldsMessage,
} from "@livingbot/core";
import { Button, Spinner } from "@livingbot/ui-web";
import { ArrowDown } from "lucide-react";
import type { CSSProperties, RefObject } from "react";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { WorkingIndicator } from "../../components/ai/CollaborationMarker";
import { VoiceChatCard } from "../../components/call/VoiceChatCard";
import type { ArtifactTarget } from "../../lib/artifact-open";
import { mergeLiveProgress } from "../../lib/live-progress-merge";
import type { MessageFeedbackHandler } from "../../lib/message-feedback";
import type { PendingSend } from "../../lib/pending-send";
import { pendingTranscriptItems } from "../../lib/pending-send";
import { quoteDraftForSelection } from "../../lib/quote-selection";
import { messageHasVisibleBlocks } from "../../lib/tool-activity-view";
import { CHAT_COLUMN_PADDING } from "../../lib/transcript-layout";
import type { TranscriptSpot } from "../../lib/transcript-scroll";
import {
  transcriptAnchorRestoreTop,
  transcriptIsNearEnd,
  transcriptMovedDown,
  transcriptRestoreTop,
  transcriptSpotAt,
} from "../../lib/transcript-scroll";
import { useTurnRailPreference } from "../../lib/turn-rail-preference";
import { chatTurns } from "../../lib/turn-titles";
import { STREAM_REVEAL_EVENT } from "../../lib/use-stream-reveal";
import { TimeSeparator, UnreadDivider } from "./chat-context";
import { previewMessageText } from "./chat-shared";
import type { ImportSetupTarget } from "./import-setup-card";
import { MessageView } from "./message-view";
import { PendingMessage } from "./pending-message";
import { QuoteSelectionButton } from "./quote-selection-button";
import { TurnRail } from "./turn-rail";
import { useTranscriptResize } from "./use-transcript-resize";

/** User messages stay compact; Bot responses use the available transcript width. */
export function bubbleFrameWidth(role: ThreadMessage["role"]) {
  return role === "user"
    ? "max-w-[min(84%,calc(100%_-_8rem),39rem)] [@media(hover:none)]:max-w-[min(84%,39rem)]"
    : "w-full max-w-full";
}

/** No send is in flight in transcripts that have no composer of their own. */
const NO_PENDING_SENDS: PendingSend[] = [];

export const Transcript = memo(function Transcript({
  scrollRef,
  threadKey,
  spots,
  scrollRequest,
  onScrollRequestHandled,
  followRequest,
  artifactTarget,
  transcript,
  pendingSends = NO_PENDING_SENDS,
  onRetryPendingSend,
  showToolActivity,
  olderCursor,
  unreadAfterSeq,
  loadingOlder,
  answerableAskIds,
  dismissableAskIds,
  running,
  activeRunIds,
  userBubble,
  onCallBack,
  onLoadOlder,
  onOpenBot,
  onAnswer,
  onReply,
  onMarkUnread,
  markedUnreadMessageId,
  onQuote,
  onFeedback,
  onJumpToMessage,
  onOpenPeerMessages,
  memberName,
  peerBot,
  onRefresh,
  onBotChanged,
  onAddRoutine,
  voiceReady,
  speakingMessageId,
  onSpeak,
  onOpenComputer,
  onOpenImportSetup,
  onRetryTurn,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Identifies the chat this transcript belongs to; its reading position survives a switch. */
  threadKey?: string;
  /** Where each chat was left, shared across transcript mounts. */
  spots?: Map<string, TranscriptSpot>;
  scrollRequest: { messageId: string; nonce: number; alignment?: "start" | "center" } | null;
  onScrollRequestHandled: () => void;
  /** Changes when you send: the view moves to the end and follows the reply. */
  followRequest: number;
  artifactTarget: ArtifactTarget;
  transcript: FoldedTranscript<ThreadMessage>;
  /** Your messages still on their way to the server, shown without waiting for it. */
  pendingSends?: PendingSend[];
  /** Sends one of them again, with the identity it already has. */
  onRetryPendingSend?: (nonce: string, imageHandling?: "file") => void;
  showToolActivity: boolean;
  olderCursor: number | null;
  /** The seq read up to when this chat opened; null when nothing was unread. */
  unreadAfterSeq: number | null;
  loadingOlder: boolean;
  answerableAskIds: Set<string>;
  dismissableAskIds: Set<string>;
  running: boolean;
  /** The runs still working: only the reply one of them produced opens by itself. */
  activeRunIds: ReadonlySet<string>;
  /** Your bubbles take the bot's color in its own chat. */
  userBubble?: { background: string; foreground: string };
  /** Calls the bot back from a missed call in the transcript. */
  onCallBack?: () => void;
  onLoadOlder: () => void | Promise<void>;
  onOpenBot: (botId: string) => void;
  onAnswer: (
    message: ThreadMessage,
    text: string,
    fields?: LoginFieldInput[],
    dismiss?: boolean,
    remember?: false,
  ) => Promise<void>;
  onReply: (message: ThreadMessage) => void;
  onMarkUnread: (message: ThreadMessage) => void;
  markedUnreadMessageId?: string;
  onQuote: (message: ThreadMessage, quote: string) => void;
  onFeedback: MessageFeedbackHandler;
  onJumpToMessage: (messageId: string) => void;
  onOpenPeerMessages: (peer: { peerBotId: string; peerBotName: string }) => void;
  memberName?: (botId: string | undefined) => string | undefined;
  peerBot: (
    botId: string,
  ) => { name?: string; color: string; status?: string; avatarSet?: BotAvatarSet } | undefined;
  onRefresh: () => Promise<void>;
  onBotChanged: () => Promise<void>;
  onAddRoutine: (name: string, prompt: string) => void;
  voiceReady: boolean;
  speakingMessageId: string | null;
  onSpeak: (message: ThreadMessage) => void;
  onOpenComputer: (botId?: string) => void;
  onOpenImportSetup?: (target: ImportSetupTarget) => void;
  /** Runs the newest turn again; without it the newest reply offers no retry button. */
  onRetryTurn?: (message: ThreadMessage) => void | Promise<void>;
}) {
  const { t } = useLingui();
  // A reopened chat returns to where it was left; one never read before opens on its tail.
  const spot = threadKey && spots ? spots.get(threadKey) : undefined;
  const [atEnd, setAtEnd] = useState(spot ? spot.following : true);
  const following = useRef(spot ? spot.following : true);
  /** An offset this mount has not reached yet, because its chat still renders shorter. */
  const restoring = useRef<TranscriptSpot | null>(spot && !spot.following ? spot : null);
  const restorationObservers = useRef<(() => void) | null>(null);
  const stopRestoring = useCallback(() => {
    restoring.current = null;
    restorationObservers.current?.();
    restorationObservers.current = null;
  }, []);
  const jumpScrolling = useRef(false);
  useTranscriptResize(scrollRef, following, jumpScrolling, restoring, stopRestoring);
  const autoScrolling = useRef(false);
  const lastScrollTop = useRef<number | null>(null);
  const autoScrollTimer = useRef<number | undefined>(undefined);
  const jumpButtonRef = useRef<HTMLButtonElement>(null);
  const [expandedPeerMarkers, setExpandedPeerMarkers] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // A jump to a folded reply expands its marker; the scroll effect below then finds the row.
  useLayoutEffect(() => {
    const markerId = scrollRequest && transcript.markerOf.get(scrollRequest.messageId);
    if (!markerId) return;
    setExpandedPeerMarkers((expanded) =>
      expanded.has(markerId) ? expanded : new Set(expanded).add(markerId),
    );
  }, [scrollRequest, transcript]);
  const messages = useMemo(
    () => mergeLiveProgress(expandPeerReplies(transcript, expandedPeerMarkers)),
    [transcript, expandedPeerMarkers],
  );
  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const turns = useMemo(() => chatTurns(messages, previewMessageText), [messages]);
  // A turn is the question that opened it plus every message until the next question.
  const turnOf = useMemo(() => {
    const map = new Map<string, string>();
    let current: string | undefined;
    for (const message of messages) {
      if (message.role === "user") current = message.id;
      if (current) map.set(message.id, current);
    }
    return map;
  }, [messages]);
  // Only the newest reply can be run again; an older one is history behind a newer question.
  const retryableMessageId = useMemo(() => {
    const lastReply = [...messages]
      .reverse()
      .find((message) => message.role === "bot" && !message.id.startsWith("progress:"));
    if (!lastReply) return undefined;
    const answeredLater = messages.some(
      (message) => message.role === "user" && message.seq > lastReply.seq,
    );
    return answeredLater ? undefined : lastReply.id;
  }, [messages]);
  const turnRail = useTurnRailPreference();
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const committedMentions = useRef(new Map<string, ChildBotBlock[]>());
  const mentionView = useMemo(() => {
    const view = projectBotMentions(messages);
    for (const [id, mentions] of view.mentions) {
      const previous = committedMentions.current.get(id);
      if (
        previous?.length === mentions.length &&
        mentions.every((block, index) => block === previous[index])
      ) {
        view.mentions.set(id, previous);
      }
    }
    return view;
  }, [messages]);
  // A progress tick rebuilds this view. The jump still reads the latest fold, without a new
  // callback that would rerender every memoized message.
  const mentionViewRef = useRef(mentionView);
  useLayoutEffect(() => {
    mentionViewRef.current = mentionView;
    committedMentions.current = mentionView.mentions;
  }, [mentionView]);
  const jumpToMessage = useCallback(
    (messageId: string) =>
      onJumpToMessage(mentionViewRef.current.foldedInto.get(messageId) ?? messageId),
    [onJumpToMessage],
  );
  const visibleReceipts = mentionView.visibleMessages.filter((message) =>
    messageHasVisibleBlocks(message.blocks, showToolActivity),
  );
  const exchanges = peerExchangeLines({ ...transcript, messages: visibleReceipts });
  const shownMessages = visibleReceipts.filter(
    (message) => !exchanges.lineOf.has(message.id) || exchanges.lines.has(message.id),
  );
  const separatorIds = timeSeparatorIds(shownMessages);
  const unreadDividerId = unreadDividerMessageId(shownMessages, unreadAfterSeq, olderCursor);
  const workingLabel = liveActivityLine(messages) ?? t`Working…`;
  const [quoteDraft, setQuoteDraft] = useState<{
    message: ThreadMessage;
    text: string;
    range: Range;
  } | null>(null);
  const selectingWithMouse = useRef(false);

  const evaluateSelection = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setQuoteDraft(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const contentOf = (node: Node) =>
      (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
        "[data-quote-message-id]",
      ) ?? null;
    const startContent = contentOf(range.startContainer);
    const endContent = contentOf(range.endContainer);
    // selection.toString() serializes the whole range (a Ctrl+A transcript is
    // unbounded), so it only runs once both endpoints sit in one message.
    const draft = quoteDraftForSelection(
      {
        startContent,
        endContent,
        text: startContent && startContent === endContent ? selection.toString() : "",
      },
      messageById,
    );
    setQuoteDraft((prev) => {
      if (!draft) return null;
      // Repeat firings for an unchanged selection reuse the draft so the
      // transcript isn't re-rendered by every unrelated selection event. A
      // moved selection (e.g. keyboard-selecting a second occurrence of the
      // same text) must carry its new Range — the pill anchors to it.
      if (
        prev &&
        prev.message === draft.message &&
        prev.text === draft.text &&
        prev.range.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
        prev.range.compareBoundaryPoints(Range.END_TO_END, range) === 0
      ) {
        return prev;
      }
      return { ...draft, range };
    });
  }, [messageById]);

  // A click, selection or small nudge that ends near the end leaves the reader at the
  // latest message, so new messages keep following; scrolling away beyond it does not.
  const followIfNearEnd = useCallback(() => {
    const element = scrollRef.current;
    if (element && !jumpScrolling.current && transcriptIsNearEnd(element)) {
      following.current = true;
    }
  }, [scrollRef]);

  // Keyboard and assistive-tech selections never reach a mouseup, so the pill
  // lifecycle listens on selectionchange; the mouse flag keeps it hidden while
  // a drag is still in flight.
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      selectingWithMouse.current = true;
      if ((event.target as Element | null)?.closest?.("[data-quote-selection]")) return;
      setQuoteDraft(null);
    };
    const onMouseUp = () => {
      selectingWithMouse.current = false;
      // Clicks and selection drags end here even when released over the composer.
      followIfNearEnd();
      evaluateSelection();
    };
    const onSelectionChange = () => {
      if (!selectingWithMouse.current) evaluateSelection();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setQuoteDraft(null);
    };
    // A drag that ends outside the window never fires document mouseup; reset
    // the flag on blur so keyboard selections keep working afterwards.
    const onWindowBlur = () => {
      selectingWithMouse.current = false;
    };
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("mouseup", onMouseUp, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [evaluateSelection, followIfNearEnd]);
  const snapToEnd = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    stopRestoring();
    following.current = true;
    autoScrolling.current = false;
    setAtEnd(true);
    element.scrollTo({ top: element.scrollHeight, behavior: "auto" });
  }, [scrollRef]);

  // Paced reply text grows between thread updates. A reader already following the
  // tail keeps it in view; one who scrolled away is left where they are.
  useEffect(() => {
    const onReveal = () => {
      const element = scrollRef.current;
      if (!element || !following.current || jumpScrolling.current || autoScrolling.current) return;
      element.scrollTop = element.scrollHeight;
    };
    window.addEventListener(STREAM_REVEAL_EVENT, onReveal);
    return () => window.removeEventListener(STREAM_REVEAL_EVENT, onReveal);
  }, [scrollRef]);

  const jumpToLatest = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    stopRestoring();
    following.current = true;
    autoScrolling.current = !reducedMotion;
    setAtEnd(true);
    element.scrollTo({
      top: element.scrollHeight,
      behavior: reducedMotion ? "auto" : "smooth",
    });
    window.clearTimeout(autoScrollTimer.current);
    // Fallback only: onScroll clears autoScrolling once near-end is reached.
    autoScrollTimer.current = window.setTimeout(
      () => {
        autoScrolling.current = false;
      },
      reducedMotion ? 0 : 2_000,
    );
  }, [scrollRef]);

  const scrolledJump = useRef<number | null>(null);
  const jumpScrollTimer = useRef<number | undefined>(undefined);
  const endJumpScroll = useCallback(() => {
    jumpScrolling.current = false;
    window.clearTimeout(jumpScrollTimer.current);
    scrollRef.current?.removeEventListener("scrollend", endJumpScroll);
  }, [scrollRef]);
  // A jump scroll must win over follow-the-tail: unfollow inside the commit
  // that mounts the row so a live commit cannot cancel the animation, keep
  // retrying while the pinned window is still rendering, and suppress the
  // near-end follow re-arm only for the jump's own scroll events — scrollend
  // (or user input interrupting it, which also fires scrollend) ends the
  // suppression, with the timeout as fallback when no scroll happens.
  useLayoutEffect(() => {
    if (!scrollRequest || scrolledJump.current === scrollRequest.nonce) return;
    const element = scrollRef.current;
    const row = element?.querySelector(
      `[data-message-id="${CSS.escape(exchanges.lineOf.get(scrollRequest.messageId) ?? scrollRequest.messageId)}"]`,
    );
    if (!element || !row) return;
    scrolledJump.current = scrollRequest.nonce;
    stopRestoring();
    following.current = false;
    autoScrolling.current = false;
    jumpScrolling.current = true;
    element.addEventListener("scrollend", endJumpScroll, { once: true });
    window.clearTimeout(jumpScrollTimer.current);
    jumpScrollTimer.current = window.setTimeout(endJumpScroll, 2_000);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Streaming layout updates can interrupt a smooth jump before it reaches the row.
    row.scrollIntoView({ behavior: "auto", block: scrollRequest.alignment ?? "center" });
    row.animate(
      reducedMotion
        ? [{ backgroundColor: "var(--muted)" }, { backgroundColor: "var(--muted)" }]
        : [
            { backgroundColor: "transparent" },
            { backgroundColor: "var(--muted)" },
            { backgroundColor: "transparent" },
          ],
      { duration: 1200 },
    );
    onScrollRequestHandled();
  }, [messages, scrollRequest, scrollRef, endJumpScroll, onScrollRequestHandled, exchanges.lineOf]);

  // The margin follows the reader: the turn being read is the last one whose opening message
  // has passed the top of the viewport. Recomputed at most once a frame while scrolling.
  const activeTurnFrame = useRef<number | undefined>(undefined);
  const syncActiveTurn = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const anchors = element.querySelectorAll<HTMLElement>("[data-turn-anchor]");
    let current: string | null = anchors[0]?.dataset.turnAnchor ?? null;
    // Reading the tail means the newest turn is the one you are on, however far its opening
    // message sits above the fold.
    const top = transcriptIsNearEnd(element) ? Number.POSITIVE_INFINITY : element.scrollTop + 24;
    for (const anchor of anchors) {
      if (anchor.offsetTop > top) break;
      current = anchor.dataset.turnAnchor ?? current;
    }
    setActiveTurnId((previous) => (previous === current ? previous : current));
  }, [scrollRef]);
  const scheduleActiveTurn = useCallback(() => {
    if (activeTurnFrame.current !== undefined) return;
    activeTurnFrame.current = window.requestAnimationFrame(() => {
      activeTurnFrame.current = undefined;
      syncActiveTurn();
    });
  }, [syncActiveTurn]);
  useLayoutEffect(() => {
    syncActiveTurn();
  }, [syncActiveTurn, messages]);
  useEffect(
    () => () => {
      if (activeTurnFrame.current !== undefined)
        window.cancelAnimationFrame(activeTurnFrame.current);
    },
    [],
  );
  // A margin click opens its turn at the top of the viewport, not centered: the turn is read
  // from the person's own words downward.
  const jumpToTurn = useCallback(
    (messageId: string) => {
      const element = scrollRef.current;
      if (!element) return;
      setActiveTurnId(messageId);
      const row = element.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(messageId)}"]`,
      );
      // Not in the loaded window: let the chat fetch around it.
      if (!row) {
        onJumpToMessage(messageId);
        return;
      }
      following.current = false;
      autoScrolling.current = false;
      jumpScrolling.current = true;
      element.addEventListener("scrollend", endJumpScroll, { once: true });
      window.clearTimeout(jumpScrollTimer.current);
      jumpScrollTimer.current = window.setTimeout(endJumpScroll, 2_000);
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      element.scrollTo({
        top: Math.max(0, row.offsetTop - 12),
        behavior: reducedMotion ? "auto" : "smooth",
      });
      row.animate(
        reducedMotion
          ? [{ backgroundColor: "var(--muted)" }, { backgroundColor: "var(--muted)" }]
          : [
              { backgroundColor: "transparent" },
              { backgroundColor: "var(--muted)" },
              { backgroundColor: "transparent" },
            ],
        { duration: 1200 },
      );
    },
    [scrollRef, onJumpToMessage, endJumpScroll],
  );

  const followedRequest = useRef(followRequest);
  useLayoutEffect(() => {
    if (followedRequest.current === followRequest) return;
    followedRequest.current = followRequest;
    snapToEnd();
  }, [followRequest, snapToEnd]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const restore = () => {
      const spot = restoring.current;
      if (spot === null) return;
      if (spot.anchor) {
        const row = element.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(spot.anchor.messageId)}"]`,
        );
        if (!row) {
          // The remembered row may not be in the first history page. Use the old offset only
          // as a temporary view; once the row arrives, the anchor corrects layout differences.
          element.scrollTop = transcriptRestoreTop(spot.scrollTop, element) ?? element.scrollHeight;
          setAtEnd(transcriptIsNearEnd(element));
          return;
        }
        const viewportTop = element.getBoundingClientRect().top;
        element.scrollTop = transcriptAnchorRestoreTop(
          element.scrollTop,
          viewportTop,
          row.getBoundingClientRect().top,
          spot.anchor.offset,
        );
        setAtEnd(transcriptIsNearEnd(element));
        return;
      }
      const top = transcriptRestoreTop(spot.scrollTop, element);
      // While content is shorter, hold at its current end. Keep the requested position alive:
      // widgets and rich blocks can grow after the message array has stopped changing.
      element.scrollTop = top ?? element.scrollHeight;
      setAtEnd(transcriptIsNearEnd(element));
    };
    restore();
    if (restoring.current === null) {
      if (following.current) snapToEnd();
      else setAtEnd(transcriptIsNearEnd(element));
      return;
    }

    // Observe message rows (including newly inserted rows) so async widget/image sizing cannot
    // strand a returning reader at the temporary bottom used while history is still loading.
    const sizes = new ResizeObserver(restore);
    const observeRows = (node: ParentNode) => {
      node.querySelectorAll("[data-message-id]").forEach((row) => {
        sizes.observe(row);
      });
    };
    observeRows(element);
    const additions = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((node) => {
          if (node instanceof HTMLElement) {
            if (node.matches("[data-message-id]")) sizes.observe(node);
            observeRows(node);
          }
        });
      }
      restore();
    });
    additions.observe(element, { childList: true, subtree: true });
    const disconnect = () => {
      additions.disconnect();
      sizes.disconnect();
    };
    restorationObservers.current = disconnect;
    return () => {
      disconnect();
      if (restorationObservers.current === disconnect) restorationObservers.current = null;
    };
  }, [messages, pendingSends, running, scrollRef, snapToEnd]);

  useLayoutEffect(() => {
    const button = jumpButtonRef.current;
    if (atEnd && button && document.activeElement === button) {
      button.blur();
    }
  }, [atEnd]);

  const loadOlder = useCallback(() => {
    const wasFollowing = following.current;
    // Prepend must not race the messages-driven snap-to-end follow path.
    following.current = false;
    autoScrolling.current = false;
    const pending = onLoadOlder();
    if (!pending) return;
    return Promise.resolve(pending).catch((error) => {
      const element = scrollRef.current;
      if (wasFollowing && element && transcriptIsNearEnd(element)) {
        following.current = true;
        setAtEnd(true);
      }
      throw error;
    });
  }, [onLoadOlder, scrollRef]);

  useEffect(
    () => () => {
      window.clearTimeout(autoScrollTimer.current);
      window.clearTimeout(jumpScrollTimer.current);
    },
    [],
  );

  return (
    <div className="relative flex min-h-0 flex-1">
      {turnRail.enabled && turns.length > 0 ? (
        <TurnRail
          turns={turns}
          activeId={activeTurnId}
          onJump={jumpToTurn}
          visibleCount={turnRail.count}
        />
      ) : null}
      <div
        ref={scrollRef}
        data-testid="transcript"
        onPointerDown={(event) => {
          lastScrollTop.current = event.currentTarget.scrollTop;
          autoScrolling.current = false;
          following.current = false;
          stopRestoring();
        }}
        onTouchStart={(event) => {
          lastScrollTop.current = event.currentTarget.scrollTop;
          autoScrolling.current = false;
          following.current = false;
          stopRestoring();
        }}
        onScrollEnd={followIfNearEnd}
        onWheel={(event) => {
          // Any deliberate wheel movement takes ownership from a pending restore.
          stopRestoring();
          if (event.deltaY < 0) {
            lastScrollTop.current = event.currentTarget.scrollTop;
            autoScrolling.current = false;
            following.current = false;
            stopRestoring();
          }
        }}
        onScroll={(event) => {
          const scrolledDown = transcriptMovedDown(
            lastScrollTop.current,
            event.currentTarget.scrollTop,
          );
          lastScrollTop.current = event.currentTarget.scrollTop;
          const nearEnd = transcriptIsNearEnd(event.currentTarget);
          setAtEnd(nearEnd);
          scheduleActiveTurn();
          // A jump scroll owns the viewport until its animation settles; its
          // own near-end crossings must not re-arm tail-following.
          if (!jumpScrolling.current) {
            if (nearEnd) {
              if (scrolledDown) following.current = true;
              if (autoScrolling.current) {
                autoScrolling.current = false;
                window.clearTimeout(autoScrollTimer.current);
              }
            } else if (!autoScrolling.current) {
              following.current = false;
            }
          }
          // Where this chat was left, for the next time it opens.
          if (restoring.current === null && threadKey && spots) {
            const viewport = event.currentTarget.getBoundingClientRect();
            const anchorRow = [
              ...event.currentTarget.querySelectorAll<HTMLElement>("[data-message-id]"),
            ].find((row) => row.getBoundingClientRect().bottom > viewport.top);
            const anchor = anchorRow
              ? {
                  messageId: anchorRow.dataset.messageId!,
                  offset: anchorRow.getBoundingClientRect().top - viewport.top,
                }
              : undefined;
            spots.set(threadKey, transcriptSpotAt(event.currentTarget, following.current, anchor));
          }
        }}
        className={`rk-scroll isolate flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto scroll-pt-4 scroll-pb-7 pt-6 pb-12 md:pt-7 md:pb-13 ${CHAT_COLUMN_PADDING}`}
        style={
          {
            overflowAnchor: "none",
            ...(userBubble
              ? {
                  "--chat-user": userBubble.background,
                  "--chat-user-foreground": userBubble.foreground,
                }
              : {}),
          } as CSSProperties
        }
      >
        {olderCursor != null ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={loadingOlder}
            onClick={() => void loadOlder()}
            aria-label={t`Load earlier messages`}
            className="self-center text-muted-foreground"
          >
            {loadingOlder ? <Spinner aria-label={t`Loading…`} /> : null}
            {t`Load earlier messages`}
          </Button>
        ) : null}
        {pendingTranscriptItems(
          groupVoiceChats(visibleReceipts, { inlineVoiceMode: true }),
          pendingSends,
        ).map((item, index) => {
          if (item.kind === "pending") {
            return (
              <PendingMessage
                key={item.send.nonce}
                send={item.send}
                onRetry={onRetryPendingSend}
                replyAuthor={
                  item.send.replyPreview?.botId
                    ? (peerBot(item.send.replyPreview.botId)?.name ??
                      memberName?.(item.send.replyPreview.botId))
                    : undefined
                }
                onJumpToMessage={jumpToMessage}
              />
            );
          }
          if (item.kind === "voiceChat") {
            return (
              <div key={item.key}>
                {item.messages[0] && separatorIds.has(item.messages[0].id) ? (
                  <TimeSeparator
                    createdAt={item.messages[0].createdAt}
                    locale={i18n.locale || "en"}
                  />
                ) : null}
                {voiceChatHoldsMessage(item, unreadDividerId) ? (
                  <UnreadDivider
                    afterSeparator={Boolean(
                      item.messages[0] && separatorIds.has(item.messages[0].id),
                    )}
                  />
                ) : null}
                <VoiceChatCard
                  group={item}
                  revealMessageId={scrollRequest?.messageId}
                  onCallBack={onCallBack}
                />
              </div>
            );
          }
          const message = item.message;
          if (!messageHasVisibleBlocks(message.blocks, showToolActivity)) return null;
          const peerReceipt = isPeerReceiptBlocks(message.blocks);
          return (
            <Fragment key={message.id}>
              {separatorIds.has(message.id) ? (
                <TimeSeparator createdAt={message.createdAt} locale={i18n.locale || "en"} />
              ) : null}
              {message.id === unreadDividerId ? (
                <UnreadDivider afterSeparator={separatorIds.has(message.id)} />
              ) : null}
              <div
                data-message-id={message.id}
                data-turn-anchor={message.role === "user" && !peerReceipt ? message.id : undefined}
                data-turn-of={turnOf.get(message.id)}
                className={
                  peerReceipt
                    ? "relative py-0.5"
                    : `group/message relative hover:z-[1] ${message.role === "user" && index > 0 ? "mt-6 md:mt-8" : ""}`
                }
              >
                <div
                  className={
                    peerReceipt
                      ? undefined
                      : `relative flex ${message.role === "user" ? "justify-end" : "justify-start"}`
                  }
                >
                  <div
                    data-testid={peerReceipt ? undefined : "message-bubble-frame"}
                    className={
                      peerReceipt
                        ? undefined
                        : message.role === "bot" ||
                            message.blocks.some(
                              (block) => block.kind === "ask" || block.kind === "mcp_approval",
                            )
                          ? "relative w-full min-w-0 max-w-full"
                          : `relative ${message.blocks.some((block) => block.kind === "app_connect") ? "w-full" : "w-fit"} min-w-0 ${bubbleFrameWidth(message.role)}`
                    }
                  >
                    <MessageView
                      artifactTarget={artifactTarget}
                      message={message}
                      markedUnread={message.id === markedUnreadMessageId}
                      mentions={mentionView.mentions.get(message.id)}
                      canAnswer={answerableAskIds.has(message.id)}
                      canDismiss={dismissableAskIds.has(message.id)}
                      onOpenBot={onOpenBot}
                      onOpenPeerMessages={onOpenPeerMessages}
                      peerExchange={exchanges.lines.get(message.id)}
                      onAnswer={onAnswer}
                      speakerName={
                        peerReceipt
                          ? undefined
                          : message.role === "bot"
                            ? memberName?.(message.botId)
                            : undefined
                      }
                      memberName={memberName}
                      peerBot={peerBot}
                      replyParent={
                        message.replyToMessageId
                          ? messageById.get(message.replyToMessageId)
                          : undefined
                      }
                      onJumpToMessage={jumpToMessage}
                      onRefresh={onRefresh}
                      onBotChanged={onBotChanged}
                      onAddRoutine={onAddRoutine}
                      voiceReady={voiceReady}
                      speaking={speakingMessageId === message.id}
                      onSpeak={onSpeak}
                      onOpenComputer={onOpenComputer}
                      onOpenImportSetup={onOpenImportSetup}
                      showToolActivity={showToolActivity}
                      active={
                        message.role === "bot" &&
                        message.runId !== undefined &&
                        activeRunIds.has(message.runId)
                      }
                      onReply={onReply}
                      onMarkUnread={onMarkUnread}
                      onFeedback={onFeedback}
                      turnId={turnOf.get(message.id)}
                      canRetry={message.id === retryableMessageId && Boolean(onRetryTurn)}
                      onRetryTurn={onRetryTurn}
                    />
                  </div>
                </div>
              </div>
            </Fragment>
          );
        })}
        {running &&
        !messages.some(
          (message) => message.id.startsWith("progress:") && liveMessageComposing(message.blocks),
        ) ? (
          <WorkingIndicator label={workingLabel} />
        ) : null}
      </div>
      {quoteDraft ? (
        <QuoteSelectionButton
          range={quoteDraft.range}
          onQuote={() => {
            onQuote(quoteDraft.message, quoteDraft.text);
            window.getSelection()?.removeAllRanges();
            setQuoteDraft(null);
          }}
        />
      ) : null}
      <Button
        ref={jumpButtonRef}
        variant="floating"
        size="icon-lg"
        aria-label={t`Jump to latest`}
        aria-hidden={atEnd}
        tabIndex={atEnd ? -1 : 0}
        onClick={jumpToLatest}
        className={`absolute bottom-11 left-1/2 z-20 -translate-x-1/2 shadow-md transition-[opacity,transform,background-color] duration-200 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none ${
          atEnd ? "pointer-events-none translate-y-2 opacity-0" : "translate-y-0 opacity-100"
        }`}
      >
        <ArrowDown strokeWidth={1.8} className="size-[17px]" />
      </Button>
    </div>
  );
});

/**
 * Floating Quote action anchored to the selection's bounding rect. Measures
 * itself after mount so it can flip below the selection when there is no room
 * above and stay clamped inside the viewport; re-anchors on scroll/resize.
 */
