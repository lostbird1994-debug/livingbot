import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import type { BotAvatarSet, LoginFieldInput, ThreadMessage } from "@livingbot/contracts";
import type { ChildBotBlock, FoldedTranscript } from "@livingbot/core";
import {
  expandPeerReplies,
  groupVoiceChats,
  isPeerReceiptBlocks,
  liveMessageComposing,
  peerExchangeLines,
  projectBotMentions,
  timeSeparatorIds,
  unreadDividerMessageId,
  voiceChatHoldsMessage,
} from "@livingbot/core";
import { Button, Skeleton, Spinner } from "@livingbot/ui-web";
import { ArrowDown } from "lucide-react";
import type { CSSProperties, ReactNode, RefObject } from "react";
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
import { VoiceChatCard } from "../../components/call/VoiceChatCard";
import { GoalCardMessage } from "../../components/goal/GoalCardMessage";
import { UserAvatar } from "../../components/UserAvatar";
import { useUserProfile } from "../../lib/user-profile";
import {
  PeerInboxCards,
  PeerRequestLine,
  PeerThreadDialog,
  peerLetterForMessage,
  usePeerLetters,
} from "../../components/peer-letters";
import { PeerRequestCard } from "../../components/peer-request-card";
import { isPeerSendOnlyTurn } from "../../lib/peer-send-view";
import type { ArtifactTarget } from "../../lib/artifact-open";
import { mergeFileChangeRuns } from "../../lib/file-change-merge";
import { mergeLiveProgress } from "../../lib/live-progress-merge";
import type { MessageFeedbackHandler } from "../../lib/message-feedback";
import type { PendingSend } from "../../lib/pending-send";
import { pendingTranscriptItems } from "../../lib/pending-send";
import { noteThreadSwitchPaint, recordTranscriptRestore } from "../../lib/performance";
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
import {
  mountToReach,
  TRANSCRIPT_MOUNT,
  TRANSCRIPT_MOUNT_STEP,
  transcriptStart,
} from "../../lib/transcript-window";
import { useTurnRailPreference } from "../../lib/turn-rail-preference";
import { chatTurns } from "../../lib/turn-titles";
import { STREAM_REVEAL_EVENT } from "../../lib/use-stream-reveal";
import { TimeSeparator, UnreadDivider } from "./chat-context";
import { FALLBACK_BOT_COLOR, previewMessageText } from "./chat-shared";
import type { ImportSetupTarget } from "./import-setup-card";
import { MessageView } from "./message-view";
import { PendingMessage } from "./pending-message";
import { PendingReply } from "./pending-reply";
import { QuoteSelectionButton } from "./quote-selection-button";
import { TurnRail } from "./turn-rail";
import { useTranscriptResize } from "./use-transcript-resize";

/** User messages stay compact; Bot responses use the available transcript width. */
export function bubbleFrameWidth(role: ThreadMessage["role"]) {
  return role === "user" ? "max-w-[min(84%,39rem)]" : "w-full max-w-full";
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
  waitingCount = 0,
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
  sending = false,
  activeRunIds,
  userBubble,
  onCallBack,
  onLoadOlder,
  onOpenBot,
  onAnswer,
  onReply,
  onSubmitEdit,
  onQuote,
  onFeedback,
  onJumpToMessage,
  onOpenPeerMessages,
  memberName,
  peerBot,
  peerInboxBotId,
  onRefresh,
  onBotChanged,
  onAddRoutine,
  voiceReady,
  speakingMessageId,
  onSpeak,
  onOpenComputer,
  onOpenImportSetup,
  onRetryTurn,
  emptyState,
  loading = false,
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
  /** Messages waiting in the composer queue: a reader on the tail stays there as they appear. */
  waitingCount?: number;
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
  /**
   * A send of yours is still on its way. The question can land in the transcript before the
   * run it opened is known here, and the frame must not blink out in that beat.
   */
  sending?: boolean;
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
  /** Rewrites this question and starts the turn over from it. */
  onSubmitEdit?: (message: ThreadMessage, text: string) => Promise<void>;
  onQuote: (message: ThreadMessage, quote: string) => void;
  onFeedback: MessageFeedbackHandler;
  onJumpToMessage: (messageId: string) => void;
  onOpenPeerMessages: (peer: { peerBotId: string; peerBotName: string }) => void;
  memberName?: (botId: string | undefined) => string | undefined;
  peerBot: (
    botId: string,
  ) => { name?: string; color: string; status?: string; avatarSet?: BotAvatarSet } | undefined;
  /** In a Bot's own chat, letters other Bots wrote to it show up here for this viewer. */
  peerInboxBotId?: string;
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
  /** Shown centered while the chat has no messages yet (the goal home's how-it-works card). */
  emptyState?: ReactNode;
  /** The chat is opening: its messages are still on their way. */
  loading?: boolean;
}) {
  const { t } = useLingui();
  const userProfile = useUserProfile();
  // A reopened chat returns to where it was left; one never read before opens on its tail.
  const spot = threadKey && spots ? spots.get(threadKey) : undefined;
  const [atEnd, setAtEnd] = useState(spot ? spot.following : true);
  const peerLetters = usePeerLetters();
  const [peerThread, setPeerThread] = useState<string | null>(null);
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
    () =>
      mergeFileChangeRuns(
        mergeLiveProgress(expandPeerReplies(transcript, expandedPeerMarkers)),
      ),
    [transcript, expandedPeerMarkers],
  );
  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const turns = useMemo(() => chatTurns(messages, previewMessageText), [messages]);
  // Read by the scroll recorder, which must not re-create its callbacks on every render.
  const messageCount = useRef(0);
  messageCount.current = messages.length;
  useEffect(() => {
    noteThreadSwitchPaint();
  }, [messages]);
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
  // A routine's reply runs its schedule once more rather than answering a question again.
  const retryableMessageId = useMemo(() => {
    const lastReply = [...messages]
      .reverse()
      .find(
        (message) =>
          message.role === "bot" &&
          !message.id.startsWith("progress:") &&
          !message.id.startsWith("peer-answer:"),
      );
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
  const visibleReceipts = useMemo(
    () =>
      mentionView.visibleMessages.filter((message) =>
        messageHasVisibleBlocks(message.blocks, showToolActivity),
      ),
    [mentionView, showToolActivity],
  );
  const exchanges = useMemo(
    () => peerExchangeLines({ ...transcript, messages: visibleReceipts }),
    [transcript, visibleReceipts],
  );
  const shownMessages = visibleReceipts.filter(
    (message) => !exchanges.lineOf.has(message.id) || exchanges.lines.has(message.id),
  );
  const unreadDividerId = unreadDividerMessageId(shownMessages, unreadAfterSeq, olderCursor);
  // What the transcript draws, before any windowing: pending sends always sit at the end.
  const items = useMemo(
    () =>
      pendingTranscriptItems(
        groupVoiceChats(visibleReceipts, { inlineVoiceMode: true }),
        pendingSends,
      ),
    [visibleReceipts, pendingSends],
  );
  // Separators follow the drawn sequence, sends still in flight included. Reading them from the
  // receipts alone drew a send's separator only once its own message landed, which inserted a
  // line above the bubble the reader was already looking at and moved it in that same frame.
  const drawnIds = new Set(shownMessages.map((message) => message.id));
  const separatorIds = timeSeparatorIds(
    items.flatMap((item) => {
      if (item.kind === "pending") return [{ id: item.send.nonce, createdAt: item.send.createdAt }];
      const first = item.kind === "voiceChat" ? item.messages[0] : item.message;
      return first && drawnIds.has(first.id) ? [{ id: first.id, createdAt: first.createdAt }] : [];
    }),
  );
  // Your question is the last thing said and nothing has answered it yet. The send itself
  // decides this, not the run: waiting for the run is what left the bot's frame missing for
  // the second between pressing Enter and the server taking it.
  const composingLiveReply = messages.some(
    (message) => message.id.startsWith("progress:") && liveMessageComposing(message.blocks),
  );
  // The send itself says the bot will answer. Reading it from the list's last item made the
  // frame wait for whatever row arrived next, which is the beat this removes.
  const openSend = pendingSends.at(-1);
  // Your question can reach the transcript one event before the run it opened does: the message
  // carries your nonce, so the bubble steps aside, while the run is still only on its way back
  // from the send. Waiting for the run alone is what let the head blink out in that beat and
  // come back with the bot's first block.
  const awaitingReply =
    !composingLiveReply &&
    (openSend
      ? openSend.status !== "failed"
      : (running || sending) && shownMessages.at(-1)?.role === "user");
  // A group answers from whichever member takes it, so its head is only drawn when known.
  const replyBotId = "botId" in artifactTarget ? artifactTarget.botId : undefined;
  const replyBot = replyBotId ? peerBot(replyBotId) : undefined;
  const itemIndex = useMemo(() => {
    const index = new Map<string, number>();
    items.forEach((item, position) => {
      if (item.kind === "pending") index.set(item.send.nonce, position);
      else if (item.kind === "voiceChat")
        for (const message of item.messages) index.set(message.id, position);
      else index.set(item.message.id, position);
    });
    return index;
  }, [items]);
  // How much of the chat is on the page. Unset means the newest messages only.
  const [mount, setMount] = useState<number | null>(null);
  // A chat reopened away from its tail mounts as far back as the message it was left on, once.
  const reopenMount = useRef<number | null>(null);
  if (reopenMount.current === null && items.length > 0) {
    const anchorId = restoring.current?.anchor?.messageId;
    const anchor = anchorId ? itemIndex.get(anchorId) : undefined;
    reopenMount.current =
      anchor === undefined ? TRANSCRIPT_MOUNT : mountToReach(items.length, anchor);
  }
  const mountCount = Math.min(items.length, mount ?? reopenMount.current ?? TRANSCRIPT_MOUNT);
  // What arrives at the tail while the reader is away stays where it landed instead of pushing
  // the mounted edge down, which would move the history being read out from under them.
  const previousLength = useRef(items.length);
  const grownAway = useRef(0);
  if (items.length > previousLength.current && !following.current) {
    grownAway.current += items.length - previousLength.current;
  }
  if (items.length < previousLength.current) grownAway.current = 0;
  previousLength.current = items.length;
  const windowStart = Math.max(0, transcriptStart(items.length, mountCount) - grownAway.current);
  const mountedItems = windowStart > 0 ? items.slice(windowStart) : items;
  /** The row at the top of the viewport, held still while more history is mounted above it. */
  const heldRow = useRef<{ id: string; offset: number } | null>(null);
  /** A message to land on once the state that mounts it has been committed. */
  const pendingPlace = useRef<{ id: string; alignment: "start" | "center" } | null>(null);
  /** Reaching the top of what is mounted brings the next stretch above it, in place. */
  const mountOlder = useCallback(() => {
    const element = scrollRef.current;
    if (!element || windowStart === 0 || restoring.current !== null || element.scrollTop > 12)
      return;
    const first = element.querySelector<HTMLElement>("[data-message-id]");
    heldRow.current = first
      ? {
          id: first.dataset.messageId!,
          offset: first.getBoundingClientRect().top - element.getBoundingClientRect().top,
        }
      : null;
    setMount(mountCount + TRANSCRIPT_MOUNT_STEP);
  }, [scrollRef, windowStart, mountCount]);
  useLayoutEffect(() => {
    const held = heldRow.current;
    const element = scrollRef.current;
    if (!held || !element) return;
    const row = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(held.id)}"]`);
    if (!row) return;
    heldRow.current = null;
    // The mounted rows above changed the coordinate space: put the held row back where it was.
    element.scrollTop +=
      row.getBoundingClientRect().top - element.getBoundingClientRect().top - held.offset;
  }, [scrollRef, mountCount]);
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
  /**
   * Content can still grow after the frame that placed the reader: an image decodes, a fold
   * measures itself, a card settles. A reader following the tail keeps the tail, so the newest
   * message never sits somewhere that moves under them a moment later.
   */
  const pinFrame = useRef<number | undefined>(undefined);
  const pinTail = useCallback(() => {
    if (pinFrame.current !== undefined) window.cancelAnimationFrame(pinFrame.current);
    const started = performance.now();
    let settled = 0;
    let lastHeight = -1;
    const step = () => {
      const element = scrollRef.current;
      if (!element || !following.current || jumpScrolling.current || restoring.current !== null) {
        pinFrame.current = undefined;
        return;
      }
      if (element.scrollHeight === lastHeight) settled += 1;
      else {
        settled = 0;
        lastHeight = element.scrollHeight;
      }
      if (element.scrollHeight - element.scrollTop - element.clientHeight > 0.5)
        element.scrollTop = element.scrollHeight;
      const elapsed = performance.now() - started;
      // Six still frames once the layout has had time to settle, or the window closing.
      if ((elapsed > 400 && settled >= 6) || elapsed > 1_500) {
        pinFrame.current = undefined;
        return;
      }
      pinFrame.current = requestAnimationFrame(step);
    };
    pinFrame.current = requestAnimationFrame(step);
  }, [scrollRef]);
  const snapToEnd = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    stopRestoring();
    following.current = true;
    autoScrolling.current = false;
    setAtEnd(true);
    const from = element.scrollTop;
    element.scrollTo({ top: element.scrollHeight, behavior: "auto" });
    recordTranscriptRestore({
      phase: "snap",
      found: true,
      from,
      wanted: element.scrollHeight,
      to: element.scrollTop,
      height: element.scrollHeight,
      viewport: element.clientHeight,
      rows: element.querySelectorAll("[data-message-id]").length,
      messages: messageCount.current,
    });
    pinTail();
  }, [scrollRef, stopRestoring, pinTail]);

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
  /** The message a jump already asked the chat to fetch, so it asks only once. */
  const fellBackFor = useRef<string | null>(null);
  const jumpScrollTimer = useRef<number | undefined>(undefined);
  const endJumpScroll = useCallback(() => {
    jumpScrolling.current = false;
    window.clearTimeout(jumpScrollTimer.current);
    scrollRef.current?.removeEventListener("scrollend", endJumpScroll);
  }, [scrollRef]);
  /** Lands on a row that is already on the page, with a brief highlight. */
  const landOnRow = useCallback(
    (element: HTMLDivElement, row: HTMLElement, alignment: "start" | "center", smooth = false) => {
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (alignment === "start")
        element.scrollTo({
          top: Math.max(0, row.offsetTop - 12),
          behavior: smooth && !reducedMotion ? "smooth" : "auto",
        });
      // Streaming layout updates can interrupt a smooth jump before it reaches the row.
      else row.scrollIntoView({ behavior: "auto", block: "center" });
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
    [],
  );
  /** A jump owns the viewport until its scroll settles, instead of following the tail. */
  const beginJump = useCallback(() => {
    following.current = false;
    autoScrolling.current = false;
    jumpScrolling.current = true;
    scrollRef.current?.addEventListener("scrollend", endJumpScroll, { once: true });
    window.clearTimeout(jumpScrollTimer.current);
    jumpScrollTimer.current = window.setTimeout(endJumpScroll, 2_000);
  }, [scrollRef, endJumpScroll]);
  // A jump scroll must win over follow-the-tail: unfollow inside the commit
  // that mounts the row so a live commit cannot cancel the animation, keep
  // retrying while the pinned window is still rendering, and suppress the
  // near-end follow re-arm only for the jump's own scroll events — scrollend
  // (or user input interrupting it, which also fires scrollend) ends the
  // suppression, with the timeout as fallback when no scroll happens.
  useLayoutEffect(() => {
    if (!scrollRequest || scrolledJump.current === scrollRequest.nonce) return;
    const element = scrollRef.current;
    if (!element) return;
    const targetId = exchanges.lineOf.get(scrollRequest.messageId) ?? scrollRequest.messageId;
    const row = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(targetId)}"]`);
    if (!row) {
      // The row may just sit outside the mounted window: mount back to it and land on it
      // once that commits, instead of fetching the chat around it again.
      const index = itemIndex.get(targetId);
      const needed = index === undefined ? 0 : mountToReach(items.length, index);
      if (needed > mountCount) {
        setMount(needed);
        return;
      }
      // Really outside the loaded history: let the chat fetch around it, once.
      if (fellBackFor.current !== scrollRequest.messageId) {
        fellBackFor.current = scrollRequest.messageId;
        onJumpToMessage(scrollRequest.messageId);
      }
      return;
    }
    scrolledJump.current = scrollRequest.nonce;
    stopRestoring();
    beginJump();
    landOnRow(element, row, scrollRequest.alignment ?? "center");
    onScrollRequestHandled();
  }, [
    messages,
    mountCount,
    scrollRequest,
    scrollRef,
    items.length,
    itemIndex,
    beginJump,
    landOnRow,
    onScrollRequestHandled,
    onJumpToMessage,
    exchanges.lineOf,
  ]);
  // A jump that had to mount more history first lands once that has been committed.
  useLayoutEffect(() => {
    const place = pendingPlace.current;
    const element = scrollRef.current;
    if (!place || !element) return;
    const row = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(place.id)}"]`);
    if (!row) return;
    pendingPlace.current = null;
    beginJump();
    landOnRow(element, row, place.alignment);
  }, [mountCount, scrollRef, beginJump, landOnRow]);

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
      if (!row) {
        const index = itemIndex.get(messageId);
        if (index === undefined) {
          // Not in this chat's loaded history: let the chat fetch around it.
          onJumpToMessage(messageId);
          return;
        }
        // Mounted away: pull the window back to it, then land on it in the same move.
        pendingPlace.current = { id: messageId, alignment: "start" };
        setMount(mountToReach(items.length, index));
        return;
      }
      beginJump();
      landOnRow(element, row, "start", true);
    },
    [scrollRef, itemIndex, items.length, beginJump, landOnRow, onJumpToMessage],
  );

  const followedRequest = useRef(followRequest);
  useLayoutEffect(() => {
    if (followedRequest.current === followRequest) return;
    followedRequest.current = followRequest;
    snapToEnd();
  }, [followRequest, snapToEnd]);

  const followedWaiting = useRef(waitingCount);
  useLayoutEffect(() => {
    if (followedWaiting.current === waitingCount) return;
    followedWaiting.current = waitingCount;
    // The waiting strip grows and shrinks the composer without adding a message. A reader
    // already following the tail keeps the newest reply in view; one who scrolled away stays.
    if (following.current && restoring.current === null) snapToEnd();
  }, [waitingCount, snapToEnd]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const restore = () => {
      const spot = restoring.current;
      if (spot === null) return;
      const from = element.scrollTop;
      const height = element.scrollHeight;
      const viewport = element.clientHeight;
      if (spot.anchor) {
        const row = element.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(spot.anchor.messageId)}"]`,
        );
        if (!row) {
          // The remembered row may not be in the first history page. Use the old offset only
          // as a temporary view; once the row arrives, the anchor corrects layout differences.
          const wanted = transcriptRestoreTop(spot.scrollTop, element) ?? element.scrollHeight;
          element.scrollTop = wanted;
          recordTranscriptRestore({
            phase: "offset",
            found: false,
            from,
            wanted,
            to: element.scrollTop,
            height,
            viewport,
          });
          setAtEnd(transcriptIsNearEnd(element));
          return;
        }
        const viewportTop = element.getBoundingClientRect().top;
        const wanted = transcriptAnchorRestoreTop(
          element.scrollTop,
          viewportTop,
          row.getBoundingClientRect().top,
          spot.anchor.offset,
        );
        element.scrollTop = wanted;
        recordTranscriptRestore({
          phase: "anchor",
          found: true,
          from,
          wanted,
          to: element.scrollTop,
          height,
          viewport,
        });
        setAtEnd(transcriptIsNearEnd(element));
        return;
      }
      const top = transcriptRestoreTop(spot.scrollTop, element);
      const wanted = top ?? element.scrollHeight;
      element.scrollTop = wanted;
      recordTranscriptRestore({
        phase: top === null ? "end" : "offset",
        found: false,
        from,
        wanted,
        to: element.scrollTop,
        height,
        viewport,
      });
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
      if (pinFrame.current !== undefined) window.cancelAnimationFrame(pinFrame.current);
    },
    [],
  );

  const showTurnRail = turnRail.enabled && turns.length > 0;

  return (
    <div className="relative flex min-h-0 flex-1">
      {showTurnRail ? (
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
          mountOlder();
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
        className={`rk-scroll isolate flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto scroll-pt-4 scroll-pb-7 pt-6 pb-12 md:pt-7 md:pb-13 ${CHAT_COLUMN_PADDING} ${showTurnRail ? "rk-chat-column--rail" : ""}`}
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
        {loading && messages.length === 0 && pendingSends.length === 0 ? (
          // The chat is opening and its history has not arrived: show the shape of a
          // conversation rather than an empty pane, without a line of copy to read.
          <div data-testid="transcript-loading" aria-hidden="true" className="flex flex-col gap-3">
            <Skeleton className="h-9 w-2/5 self-end rounded-2xl" />
            <Skeleton className="h-24 w-3/4 rounded-2xl" />
            <Skeleton className="h-9 w-1/3 self-end rounded-2xl" />
            <Skeleton className="h-16 w-2/3 rounded-2xl" />
          </div>
        ) : null}
        {emptyState && !loading && messages.length === 0 && pendingSends.length === 0 ? (
          <div data-testid="transcript-empty" className="flex flex-1 items-center justify-center py-6">
            {emptyState}
          </div>
        ) : null}
        {peerInboxBotId ? (
          <PeerInboxCards
            letters={peerLetters.filter((letter) => letter.toBotId === peerInboxBotId)}
            onOpenThread={(root) => setPeerThread(root)}
          />
        ) : null}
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
        {mountedItems.map((item, position) => {
          // Position in the whole chat, so spacing between turns survives the window's edge.
          const index = windowStart + position;
          if (item.kind === "pending") {
            // The question and the reply that has not started are one movement: the bot's
            // frame is drawn in the same commit as the bubble, never a beat behind it.
            const tail = item.send.nonce === openSend?.nonce;
            return (
              <Fragment key={item.send.nonce}>
                {separatorIds.has(item.send.nonce) ? (
                  <TimeSeparator createdAt={item.send.createdAt} locale={i18n.locale || "en"} />
                ) : null}
                <PendingMessage
                  send={item.send}
                  first={index === 0}
                  onRetry={onRetryPendingSend}
                  peerBot={peerBot}
                  onOpenBot={onOpenBot}
                  replyAuthor={
                    item.send.replyPreview?.botId
                      ? (peerBot(item.send.replyPreview.botId)?.name ??
                        memberName?.(item.send.replyPreview.botId))
                      : undefined
                  }
                  onJumpToMessage={jumpToMessage}
                />
                {tail && awaitingReply ? (
                  <PendingReply
                    botId={replyBotId}
                    name={replyBot?.name ?? (replyBotId ? memberName?.(replyBotId) : undefined)}
                    color={replyBot?.color ?? FALLBACK_BOT_COLOR}
                    avatarSet={replyBot?.avatarSet}
                  />
                ) : null}
              </Fragment>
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
          const peerLetter = message.id.startsWith("peer-line:") || message.id.startsWith("peer-answer:")
            ? peerLetterForMessage(peerLetters, message.id)
            : undefined;
          // A turn that only sent a letter to a peer is fully represented by its request card
          // (the card only exists once the letter is created, so a failed send keeps its message).
          const engineRoot = message.role === "bot" && message.id.startsWith("engine:")
            ? message.id.slice("engine:".length)
            : undefined;
          const peerTurnLetter = engineRoot
            ? peerLetters.find(
                (letter) => letter.source === "tool" && letter.rootRequestId === engineRoot,
              )
            : undefined;
          if (peerTurnLetter && isPeerSendOnlyTurn(message.blocks)) return null;
          if (message.id.startsWith("peer-line:")) {
            const isSent = message.id.endsWith(":sent");
            const pausedRoot = message.id.endsWith(":paused")
              ? message.id.slice("peer-line:".length, -":paused".length)
              : undefined;
            const root = peerLetter?.rootRequestId ?? pausedRoot;
            // A private-chat request lives in one card: the question, its status and the answer.
            // The grey status lines only belong to group relays and the handoff pause notice.
            if (peerLetter?.source === "tool") {
              if (!isSent) return null;
              return (
                <Fragment key={message.id}>
                  {separatorIds.has(message.id) ? (
                    <TimeSeparator createdAt={message.createdAt} locale={i18n.locale || "en"} />
                  ) : null}
                  <div data-message-id={message.id} data-turn-of={turnOf.get(message.id)}>
                    <PeerRequestCard
                      letter={peerLetter}
                      onOpenThread={() => setPeerThread(root ?? "")}
                    />
                  </div>
                </Fragment>
              );
            }
            const text = message.blocks
              .flatMap((block) => (block.kind === "text" ? [block.text] : []))
              .join("\n");
            return (
              <Fragment key={message.id}>
                {separatorIds.has(message.id) ? (
                  <TimeSeparator createdAt={message.createdAt} locale={i18n.locale || "en"} />
                ) : null}
                <div data-message-id={message.id} data-turn-of={turnOf.get(message.id)}>
                  <PeerRequestLine
                    text={text}
                    {...(root ? { onOpen: () => setPeerThread(root) } : {})}
                  />
                </div>
              </Fragment>
            );
          }
          // A private-chat answer is folded into its request card above, not shown twice.
          if (message.id.startsWith("peer-answer:")) return null;
          // Goal mode cards in a project group carry no text blocks of their own; they render
          // from the record they point at, so they bypass the visible-block filter.
          if (message.goalCard) {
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
                  data-turn-of={turnOf.get(message.id)}
                  className="px-4 py-1.5"
                >
                  <GoalCardMessage
                    conversationId={message.threadId}
                    cardType={message.goalCard.type}
                    cardId={message.goalCard.id}
                    onRefresh={onRefresh}
                  />
                </div>
              </Fragment>
            );
          }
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
              {message.role === "system" ? (
                <div
                  data-message-id={message.id}
                  data-turn-of={turnOf.get(message.id)}
                  className="flex justify-center px-4 py-2 text-xs text-muted-foreground"
                >
                  <span className="max-w-[80%] text-center">
                    {message.blocks
                      .flatMap((block) => (block.kind === "text" ? [block.text] : []))
                      .join("\n")}
                  </span>
                </div>
              ) : (
              /* The mounted window is what bounds this list's cost. Skipping layout for off-screen
                  rows would need a reserved height per row, and wherever the estimate disagreed with
                  the real one the scroll position jumped when the row was measured. */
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
                {message.role === "user" && message.senderName ? (
                  <div className="mb-1 flex justify-end px-1 text-xs text-muted-foreground">
                    {message.senderName}
                  </div>
                ) : null}
                <div
                  className={
                    peerReceipt
                      ? undefined
                      : `relative flex ${message.role === "user" ? "items-start justify-end gap-2.5" : "justify-start"}`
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
                      onSubmitEdit={onSubmitEdit}
                      onFeedback={onFeedback}
                      turnId={turnOf.get(message.id)}
                      canRetry={message.id === retryableMessageId && Boolean(onRetryTurn)}
                      onRetryTurn={onRetryTurn}
                    />
                  </div>
                  {!peerReceipt && message.role === "user" && !message.senderName ? (
                    <UserAvatar profile={userProfile} size={30} className="mt-0.5" />
                  ) : null}
                </div>
              </div>
              )}
            </Fragment>
          );
        })}
        {/* A question already delivered (no pending bubble) still needs the bot's frame. */}
        {awaitingReply && !openSend ? (
          <PendingReply
            botId={replyBotId}
            name={replyBot?.name ?? (replyBotId ? memberName?.(replyBotId) : undefined)}
            color={replyBot?.color ?? FALLBACK_BOT_COLOR}
            avatarSet={replyBot?.avatarSet}
          />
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
      {peerThread ? (
        <PeerThreadDialog
          letters={peerLetters.filter((letter) => letter.rootRequestId === peerThread)}
          onClose={() => setPeerThread(null)}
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
