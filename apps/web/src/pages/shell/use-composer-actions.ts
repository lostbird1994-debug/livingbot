import { useLingui } from "@lingui/react/macro";
import type {
  Bot,
  ComputerStatus,
  ContextSourceRef,
  FeedbackIntent,
  FeedbackReason,
  FeedbackSentiment,
  LoginFieldInput,
  Me,
  QueuedMessage,
  ThreadMessage,
  ThreadSnapshot,
} from "@livingbot/contracts";
import {
  attachmentMaxBytes,
  attachmentMaxCount,
  attachmentSizeLabel,
  isAttachmentImageMimeType,
} from "@livingbot/contracts";
import type { ComposerMention } from "@livingbot/core";
import {
  attachmentsForThread,
  inferAttachmentMimeType,
  isActive,
  isImageInputConfirmation,
  resolveComposerSendPlan,
  validateComposerMentionBindings,
} from "@livingbot/core";
import { messageReplyPreview } from "@livingbot/core/message-quote";
import { toast } from "@livingbot/ui-web";
import type { RefObject } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  attachmentSignature,
  forgetStoredAttachments,
  readStoredAttachments,
  writeStoredAttachments,
} from "../../lib/attachment-store";
import { uploadAttachment } from "../../lib/attachment-upload";
import { requestBrowserNotificationPermission } from "../../lib/browser-notifications";
import { setComposerFileThreads, setComposerUnsavedWork } from "../../lib/composer-draft";
import { scheduleFocusPrompt } from "../../lib/focus-prompt";
import { measureImageFile, rememberImageSize } from "../../lib/image-size";
import type { FeedbackSubmitResult } from "../../lib/message-feedback";
import {
  ATTACHMENT_THREAD_MEMORY,
  recentThreadKeys,
  revokePendingAttachmentPreviews,
  usePendingAttachmentPreviewCleanup,
} from "../../lib/pending-attachments";
import type { PendingSend } from "../../lib/pending-send";
import { pendingSendsIn, shownSends } from "../../lib/pending-send";
import { measureSendStage } from "../../lib/performance";
import { canPrepareImage, prepareImage } from "../../lib/prepare-image";
import type { createSpaceRpc } from "../../lib/rpc";
import { readSeenRunErrorIds, rememberSeenRunErrorId } from "../../lib/run-error-storage";
import {
  activeThreadRuns,
  applyThreadSendReceipt,
  clearActiveThreadRuns,
  threadRunError,
} from "../../lib/thread-events";
import { primeArtifactImage } from "../../lib/use-artifact-image";
import { errorText } from "../../lib/user-error";
import { resolveBotVoicePreferences } from "../../lib/voice-assistant-pref";
import type { PendingAttachment } from "./chat-shared";
import type { QueueStripItem } from "./pending-queue";
import type { useShellNavigation } from "./use-shell-navigation";

type ThreadRefresh = RefObject<(id: string) => Promise<ThreadSnapshot>>;

/** Whether the chat this send lands in is still answering, so the message will wait in line. */
function chatTurnInFlight(
  snapshot: ThreadSnapshot | null,
  target: { botId: string } | { groupId: string },
): boolean {
  if (!snapshot) return false;
  const sameChat =
    "groupId" in target
      ? snapshot.groupId === target.groupId
      : snapshot.botId === target.botId && snapshot.groupId === undefined;
  return sameChat && activeThreadRuns(snapshot).some((run) => isActive(run.status));
}

const EMPTY_QUEUED_MESSAGES: QueuedMessage[] = [];

/**
 * What the composer sends and the chat actions beside it: attachments, replies, send, stop,
 * answers, reactions, and the errors they leave.
 */
export function useComposerActions({
  rpc,
  activeId,
  inGroup,
  groupId,
  activeBotId,
  activeGroupId,
  botsRef,
  bootstrapMe,
  activeSnapshot,
  navigate,
  refreshBots,
  refreshThreadRef,
  refreshGroupThreadRef,
  updateSnapshot,
  terminalRunReceipts,
  computerRef,
  commitComputer,
  clearReadBoundary,
  flushPendingBrowserNotifications,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  activeId: string | undefined;
  inGroup: boolean;
  groupId: string | undefined;
  activeBotId: RefObject<string | undefined>;
  activeGroupId: RefObject<string | undefined>;
  botsRef: RefObject<Bot[]>;
  bootstrapMe: Me | null | undefined;
  activeSnapshot: ThreadSnapshot | null;
  navigate: ReturnType<typeof useShellNavigation>["navigate"];
  refreshBots: () => Promise<void>;
  refreshThreadRef: ThreadRefresh;
  refreshGroupThreadRef: ThreadRefresh;
  updateSnapshot: (update: (prev: ThreadSnapshot | null) => ThreadSnapshot | null) => void;
  terminalRunReceipts: RefObject<Set<string>>;
  computerRef: RefObject<ComputerStatus | null>;
  commitComputer: (next: ComputerStatus | null) => void;
  clearReadBoundary: () => void;
  flushPendingBrowserNotifications: () => void;
}) {
  const { t } = useLingui();
  const activeSnapshotRef = useRef(activeSnapshot);
  useLayoutEffect(() => {
    activeSnapshotRef.current = activeSnapshot;
  }, [activeSnapshot]);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  usePendingAttachmentPreviewCleanup(pendingAttachments);
  const [replyTarget, setReplyTarget] = useState<ThreadMessage | null>(null);
  const [replyQuote, setReplyQuote] = useState<string | null>(null);
  // A queued message the reader took back with the pencil: its draft goes into the composer.
  const [restoredDraft, setRestoredDraft] = useState<{
    id: number;
    text: string;
    bindings: unknown[];
    contextSourceIds?: string[];
  } | null>(null);
  const restoredDraftSequence = useRef(0);
  const [sending, setSending] = useState(false);
  const [sentCount, setSentCount] = useState(0);
  useEffect(() => {
    setComposerUnsavedWork(sending || pendingAttachments.length > 0);
    return () => setComposerUnsavedWork(false);
  }, [sending, pendingAttachments.length]);
  // The sidebar marks a chat holding files, so leave it as soon as they are sent or removed.
  useEffect(() => {
    setComposerFileThreads(pendingAttachments.map((attachment) => attachment.threadKey));
  }, [pendingAttachments]);
  const sendingRef = useRef(false);
  const [sendFailure, setSendFailure] = useState<{
    message: string;
    imageConfirmation: boolean;
  } | null>(null);
  // Counts real composer edits so a late rejection cannot confirm a newer draft.
  const draftEdits = useRef(0);
  const clearImageConfirmation = useCallback(() => {
    draftEdits.current += 1;
    setSendFailure((current) => (current?.imageConfirmation ? null : current));
  }, []);
  const imageConfirmation = sendFailure?.imageConfirmation === true;
  const sendError = sendFailure?.message ?? null;
  const setSendError = useCallback((message: string | null) => {
    setSendFailure(message === null ? null : { message, imageConfirmation: false });
  }, []);
  const uploadedSendArtifacts = useRef(new Map<string, WeakMap<File, string>>());
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dismissedRunErrorIds, setDismissedRunErrorIds] =
    useState<ReadonlySet<string>>(readSeenRunErrorIds);
  const focusPromptAbortRef = useRef<AbortController | null>(null);
  const focusPromptBotIdRef = useRef<string | null>(null);

  const activePendingAttachments = useMemo(
    () => attachmentsForThread(pendingAttachments, inGroup ? groupId : activeId),
    [activeId, groupId, inGroup, pendingAttachments],
  );
  // A sent message shows before its submission returns, keyed by the nonce the server
  // stores, so the accepted message replaces it instead of repeating it.
  const [pendingSends, setPendingSends] = useState<PendingSend[]>([]);
  const pendingSendsRef = useRef(pendingSends);
  const updatePendingSends = useCallback((update: (current: PendingSend[]) => PendingSend[]) => {
    const next = update(pendingSendsRef.current);
    pendingSendsRef.current = next;
    setPendingSends(next);
  }, []);
  const pendingAttachmentsRef = useRef(pendingAttachments);
  pendingAttachmentsRef.current = pendingAttachments;
  // A bubble carries its files from the moment it appears, so the composer lets go of them
  // then instead of when the receipt lands. They stay in the draft above until the message is
  // accepted, which is what puts them back if the draft is restored.
  const filesInSends = useMemo(
    () => new Set(pendingSends.flatMap((send) => send.attachments.map(({ file }) => file))),
    [pendingSends],
  );
  const composerAttachments = useMemo(
    () => activePendingAttachments.filter((attachment) => !filesInSends.has(attachment.file)),
    [activePendingAttachments, filesInSends],
  );
  const sendThreadKey = inGroup ? groupId : activeId;
  const visiblePendingSends = useMemo(
    () => pendingSendsIn(pendingSends, sendThreadKey, activeSnapshot?.messages ?? []),
    [activeSnapshot?.messages, pendingSends, sendThreadKey],
  );
  // A send to a chat that is still answering waits in the queue, so it belongs on the
  // waiting strip from the first frame instead of showing as a sent bubble that then leaves.
  const transcriptPendingSends = useMemo(
    () => visiblePendingSends.filter((send) => !send.queueing),
    [visiblePendingSends],
  );
  const queuedMessages = useMemo<readonly QueueStripItem[]>(() => {
    const confirmed = activeSnapshot?.queue?.items ?? EMPTY_QUEUED_MESSAGES;
    // The queue item the server makes carries the send's own nonce as its id, so the row
    // keeps its identity when the receipt lands and nothing in it remounts.
    const waiting = visiblePendingSends.filter(
      (send) => send.queueing && !confirmed.some((item) => item.id === send.nonce),
    );
    if (!waiting.length) return confirmed;
    return [
      ...confirmed,
      ...waiting.map(
        (send): QueueStripItem => ({
          id: send.nonce,
          conversationId: send.threadKey,
          botId: "botId" in send.request.target ? send.request.target.botId : "",
          botIds: "botId" in send.request.target ? [send.request.target.botId] : [],
          text: send.text,
          ...(send.request.replyToMessageId
            ? { replyToMessageId: send.request.replyToMessageId }
            : {}),
          attachments: send.attachments.map((attachment) => ({
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            size: attachment.size,
            ...(attachment.width && attachment.height
              ? { width: attachment.width, height: attachment.height }
              : {}),
          })),
          position: Number.MAX_SAFE_INTEGER,
          createdAt: Date.parse(send.createdAt),
          pending: true,
        }),
      ),
    ];
  }, [activeSnapshot?.queue?.items, visiblePendingSends]);
  // The transcript showing a send is also when the draft lets go of its files: both leave in
  // one update. A live message can arrive before the submission returns, and if the bubble
  // dropped its files alone, the picture would be back in the composer for those frames.
  useEffect(() => {
    if (!pendingSends.length) return;
    const delivered = shownSends(pendingSends, activeSnapshot?.messages ?? []);
    if (!delivered.length) return;
    const retired = new Set(delivered.map((send) => send.nonce));
    const files = new Set(delivered.flatMap((send) => send.attachments.map(({ file }) => file)));
    updatePendingSends((current) => current.filter((send) => !retired.has(send.nonce)));
    setPendingAttachments((current) =>
      current.some((attachment) => files.has(attachment.file))
        ? current.filter((attachment) => !files.has(attachment.file))
        : current,
    );
  }, [activeSnapshot?.messages, pendingSends, updatePendingSends]);
  // Keep the armed reply even when its parent leaves the loaded page: the
  // server resolves a paged-out target and degrades a deleted one to a plain
  // reply instead of failing the send.
  const activeReplyTarget = replyTarget;
  const activeReplyQuote = replyTarget ? replyQuote : null;
  const clearReply = useCallback(() => {
    setReplyTarget(null);
    setReplyQuote(null);
  }, []);
  // A reply belongs to the send the user just made, not to the request behind it. The chip
  // goes the moment the message is handed off, so a slow or rejected submission cannot leave
  // it standing over a message that is already in the transcript; it comes back only when the
  // draft itself comes back, ready to be sent again.
  const repliesInFlight = useRef(
    new Map<string, { target: ThreadMessage; quote: string | null }>(),
  );
  const runError = threadRunError(activeSnapshot, dismissedRunErrorIds);
  const displayedRunError = !sendError ? runError : null;
  const displayedRunErrorId = displayedRunError ? (activeSnapshot?.run?.id ?? null) : null;
  const handleRunErrorPresented = useCallback((runId: string) => {
    rememberSeenRunErrorId(runId);
  }, []);

  function cancelFocusPrompt() {
    focusPromptAbortRef.current?.abort();
    focusPromptAbortRef.current = null;
    focusPromptBotIdRef.current = null;
  }

  /** Starts a new bot's onboarding, then offers its focus card unless the user engages first. */
  async function startFocusPrompt(botId: string, immediate: boolean) {
    // Register cancellation before awaiting start so leaving the bot during
    // startup cannot miss the abort and still schedule a late focus card.
    cancelFocusPrompt();
    const controller = new AbortController();
    focusPromptAbortRef.current = controller;
    focusPromptBotIdRef.current = botId;
    const started = await rpc.onboarding
      .start({ botId })
      .then(() => true)
      .catch(() => false);
    if (!started || controller.signal.aborted || focusPromptBotIdRef.current !== botId) {
      if (focusPromptAbortRef.current === controller) {
        focusPromptAbortRef.current = null;
        focusPromptBotIdRef.current = null;
      }
      return;
    }
    void scheduleFocusPrompt({
      immediate,
      signal: controller.signal,
      shouldSkip: () => sendingRef.current,
      prompt: async () => {
        if (focusPromptBotIdRef.current !== botId || activeBotId.current !== botId) return;
        await rpc.onboarding.promptFocus({ botId }).catch(() => undefined);
      },
    }).finally(() => {
      if (focusPromptAbortRef.current === controller) {
        focusPromptAbortRef.current = null;
        focusPromptBotIdRef.current = null;
      }
    });
  }

  useEffect(() => {
    if (focusPromptBotIdRef.current && focusPromptBotIdRef.current !== activeId) {
      cancelFocusPrompt();
    }
  }, [activeId]);

  useEffect(() => () => cancelFocusPrompt(), []);

  const rememberedThreads = useRef<string[]>([]);
  useEffect(() => {
    const threadKey = inGroup ? groupId : activeId;
    // Switching chats only changes which attachments are shown. Files pasted in another chat
    // stay with it, so coming back finds the picture still waiting to be sent.
    rememberedThreads.current = recentThreadKeys(threadKey, rememberedThreads.current);
    const keep = new Set(rememberedThreads.current);
    setPendingAttachments((current) => {
      const released = current.filter((attachment) => !keep.has(attachment.threadKey));
      if (!released.length) return current;
      revokePendingAttachmentPreviews(released);
      return current.filter((attachment) => keep.has(attachment.threadKey));
    });
    clearReply();
    setRestoredDraft(null);
    setAttachmentNotice(null);
    setSendError(null);
  }, [activeId, clearReply, groupId, inGroup]);

  // A reload keeps the files waiting in each composer: they are written to the device as they
  // are picked, so a picture pasted a moment ago is still there when the page comes back.
  const restoredStoredAttachments = useRef(false);
  const storedAttachmentSignatures = useRef(new Map<string, string>());
  useEffect(() => {
    if (restoredStoredAttachments.current) return;
    restoredStoredAttachments.current = true;
    void readStoredAttachments().then((stored) => {
      if (!stored.size) return;
      // Only the chats the composer still remembers: the rest were released by opening others.
      const remembered = [
        ...rememberedThreads.current,
        ...[...stored.keys()].filter((key) => !rememberedThreads.current.includes(key)),
      ].slice(0, ATTACHMENT_THREAD_MEMORY);
      rememberedThreads.current = remembered;
      // Chats the composer no longer keeps are released from the device too, so an old draft
      // cannot sit on disk forever.
      for (const threadKey of stored.keys()) {
        if (!remembered.includes(threadKey)) void forgetStoredAttachments(threadKey);
      }
      const restored: PendingAttachment[] = [];
      for (const threadKey of remembered) {
        const records = stored.get(threadKey);
        if (!records?.length) continue;
        storedAttachmentSignatures.current.set(threadKey, attachmentSignature(records));
        for (const record of records) {
          restored.push({
            id: record.id,
            threadKey,
            file: record.file,
            previewUrl: isAttachmentImageMimeType(record.mimeType)
              ? URL.createObjectURL(record.file)
              : undefined,
            ...(record.width && record.height
              ? { width: record.width, height: record.height }
              : {}),
          });
        }
      }
      if (!restored.length) return;
      setPendingAttachments((current) => {
        const present = new Set(
          current.map((attachment) => `${attachment.threadKey}\n${attachment.id}`),
        );
        return [
          ...current,
          ...restored.filter(
            (attachment) => !present.has(`${attachment.threadKey}\n${attachment.id}`),
          ),
        ];
      });
    });
  }, []);

  useEffect(() => {
    const groups = new Map<string, PendingAttachment[]>();
    for (const attachment of pendingAttachments) {
      const list = groups.get(attachment.threadKey) ?? [];
      list.push(attachment);
      groups.set(attachment.threadKey, list);
    }
    for (const [threadKey, list] of groups) {
      const signature = attachmentSignature(list);
      if (storedAttachmentSignatures.current.get(threadKey) === signature) continue;
      storedAttachmentSignatures.current.set(threadKey, signature);
      void writeStoredAttachments(
        threadKey,
        list.map((attachment) => ({
          id: attachment.id,
          name: attachment.file.name,
          mimeType: inferAttachmentMimeType(attachment.file.name, attachment.file.type) ?? "",
          file: attachment.file,
          ...(attachment.width && attachment.height
            ? { width: attachment.width, height: attachment.height }
            : {}),
        })),
      );
    }
    for (const threadKey of [...storedAttachmentSignatures.current.keys()]) {
      if (groups.has(threadKey)) continue;
      storedAttachmentSignatures.current.delete(threadKey);
      void forgetStoredAttachments(threadKey);
    }
  }, [pendingAttachments]);

  const answerMessage = useCallback(
    async (
      message: ThreadMessage,
      text: string,
      fields?: LoginFieldInput[],
      dismiss?: boolean,
      remember?: false,
    ) => {
      const botId = activeBotId.current;
      const groupId = activeGroupId.current;
      if (!botId && !groupId) return;
      clearReadBoundary();
      await rpc.threads.answer({
        ...(groupId ? { groupId } : { botId: botId! }),
        runId: message.runId ?? "",
        messageId: message.id,
        answer: text,
        ...(fields ? { fields } : {}),
        ...(remember === false ? { remember } : {}),
        ...(dismiss ? { dismiss: true as const } : {}),
      });
      // The answer is saved; live events can reconcile a failed refresh.
      try {
        if (groupId && activeGroupId.current === groupId) {
          await refreshGroupThreadRef.current(groupId);
        } else if (botId && activeBotId.current === botId) {
          await refreshThreadRef.current(botId);
        }
      } catch {}
    },
    [],
  );
  const submitFeedback = useCallback(
    async (
      message: ThreadMessage,
      sentiment: FeedbackSentiment | null,
      reasons: FeedbackReason[],
      note: string,
      intent?: FeedbackIntent,
    ): Promise<FeedbackSubmitResult> => {
      const botId = activeBotId.current;
      const groupId = activeGroupId.current;
      if (!botId && !groupId) return { ok: false };
      try {
        await rpc.threads.feedback({
          ...(groupId ? { groupId } : { botId: botId! }),
          messageId: message.id,
          sentiment,
          reasons,
          ...(note ? { note } : {}),
          ...(intent ? { intent } : {}),
        });
        return { ok: true };
      } catch (error) {
        // The dialog shows the failure and offers a retry; the composer has nothing to say about it.
        return { ok: false, error: errorText(error, t`Could not save feedback`) };
      }
    },
    [t],
  );
  const onAttachmentPick = useCallback(
    (files: FileList | readonly File[] | null) => {
      const threadKey = activeGroupId.current ?? activeBotId.current;
      if (!threadKey || !files?.length) return false;
      const ATTACHMENT_MAX_COUNT = attachmentMaxCount(bootstrapMe);
      const existing = attachmentsForThread(pendingAttachments, threadKey);
      const next: PendingAttachment[] = [];
      const skipped: string[] = [];
      for (const file of Array.from(files)) {
        if (existing.length + next.length >= ATTACHMENT_MAX_COUNT) {
          skipped.push(t`${file.name} (max ${ATTACHMENT_MAX_COUNT} attachments)`);
          continue;
        }
        // Raster photos get a chance to shrink before server-side size validation.
        if (file.size > attachmentMaxBytes(bootstrapMe) && !canPrepareImage(file)) {
          skipped.push(
            t`${file.name} (over ${attachmentSizeLabel(attachmentMaxBytes(bootstrapMe))})`,
          );
          continue;
        }
        const mimeType = inferAttachmentMimeType(file.name, file.type);
        if (!mimeType) {
          skipped.push(file.name);
          continue;
        }
        const id = `${file.name}-${file.size}-${file.lastModified}-${next.length}`;
        const previewUrl = isAttachmentImageMimeType(mimeType)
          ? URL.createObjectURL(file)
          : undefined;
        next.push({ id, threadKey, file, previewUrl });
        // The picture's own pixels, read now so its bubble is drawn at its final size and
        // stops growing the moment the message lands in the transcript.
        if (previewUrl) {
          void measureImageFile(file).then((size) => {
            if (!size) return;
            setPendingAttachments((current) =>
              current.map((item) => (item.id === id ? { ...item, ...size } : item)),
            );
          });
        }
      }
      if (next.length) setPendingAttachments((current) => [...current, ...next]);
      setAttachmentNotice(skipped.length ? t`Skipped ${skipped.join(", ")}` : null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return next.length > 0;
    },
    [pendingAttachments, bootstrapMe, t],
  );
  useEffect(() => {
    // Keep every live submission's uploads, including while its retry is in flight.
    if (pendingAttachments.length) return;
    const retained = new Set(pendingSends.map((send) => send.nonce));
    for (const nonce of uploadedSendArtifacts.current.keys()) {
      if (!retained.has(nonce)) uploadedSendArtifacts.current.delete(nonce);
    }
  }, [pendingAttachments, pendingSends]);
  const removeAttachment = useCallback((attachment: PendingAttachment) => {
    revokePendingAttachmentPreviews([attachment]);
    setPendingAttachments((current) => current.filter((item) => item.id !== attachment.id));
  }, []);
  /** Replaces one send's own fields, or drops it when `patch` is null. */
  const patchPendingSend = useCallback(
    (nonce: string, patch: Partial<PendingSend> | null) => {
      updatePendingSends((current) =>
        patch === null
          ? current.filter((send) => send.nonce !== nonce)
          : current.map((send) => (send.nonce === nonce ? { ...send, ...patch } : send)),
      );
    },
    [updatePendingSends],
  );
  /** Uploads whatever the send still needs and submits it again under the same nonce. */
  const deliverSend = useCallback(
    async (send: PendingSend) =>
      measureSendStage("total", async () => {
        const uploaded =
          uploadedSendArtifacts.current.get(send.nonce) ?? new WeakMap<File, string>();
        uploadedSendArtifacts.current.set(send.nonce, uploaded);
        // Every file is prepared and uploaded at once, so one heavy photo never holds the rest
        // back. Each success stays cached, so a retry repeats only what failed.
        const attached = await Promise.allSettled(
          send.attachments.map(async (attachment) => {
            const existing = uploaded.get(attachment.file);
            if (existing) return existing;
            const file = await measureSendStage("prepare", () => prepareImage(attachment.file));
            const artifact = await measureSendStage("upload", () =>
              uploadAttachment(rpc, send.request.target, file, attachment.mimeType),
            );
            uploaded.set(attachment.file, artifact.id);
            // The transcript's copy of this picture is a new artifact, so carry the size and the
            // picture itself over: the bubble that replaces this one then keeps exactly the box
            // it already had and shows the image at once, with no placeholder beat.
            if (attachment.width && attachment.height) {
              rememberImageSize(artifact.id, {
                width: attachment.width,
                height: attachment.height,
              });
            }
            if (isAttachmentImageMimeType(attachment.mimeType)) {
              primeArtifactImage(send.request.target, artifact.id, attachment.file);
            }
            return artifact.id;
          }),
        );
        const artifactIds = attached.map((result) => {
          if (result.status === "rejected") throw result.reason;
          return result.value;
        });
        const payload = {
          ...send.request.target,
          clientNonce: send.nonce,
          imageHandling: send.request.imageHandling,
          text: send.text || undefined,
          mentions: send.request.mentions?.length ? send.request.mentions : undefined,
          contextSourceIds: send.request.contextSourceIds?.length
            ? send.request.contextSourceIds
            : undefined,
          artifactIds: artifactIds.length ? artifactIds : undefined,
          replyToMessageId: send.request.replyToMessageId,
          replyQuote: send.request.replyQuote,
          draftText: send.request.draftText,
          draftBindings: send.request.draftBindings,
        };
        // The routines run in the same server operation as the message: both or neither.
        const sent = await measureSendStage("receipt", async () =>
          send.request.routineIds?.length
            ? (
                await rpc.threads.sendWithRoutines({
                  ...payload,
                  routineIds: send.request.routineIds,
                })
              ).send
            : await rpc.threads.send(payload),
        );
        uploadedSendArtifacts.current.delete(send.nonce);
        return sent;
      }),
    [rpc],
  );
  /**
   * A receipt that waited in the queue already names the item: put it into the open
   * snapshot so the waiting strip appears at once, instead of reloading the thread and
   * the roster around a message that never entered the transcript.
   */
  const applyQueuedReceipt = useCallback(
    (target: { botId: string } | { groupId: string }, item: QueuedMessage | undefined) => {
      if (!item) return;
      updateSnapshot((current) => {
        if (!current) return current;
        const sameChat =
          "groupId" in target
            ? current.groupId === target.groupId
            : current.botId === target.botId && current.groupId === undefined;
        if (!sameChat) return current;
        const queue = current.queue ?? { paused: false, items: [] as QueuedMessage[] };
        const known = queue.items.some((entry) => entry.id === item.id);
        const items = known
          ? queue.items.map((entry) => (entry.id === item.id ? item : entry))
          : [...queue.items, item];
        // The server clears a pause as soon as a new message is waiting.
        return { ...current, queue: { paused: false, items } };
      });
    },
    [updateSnapshot],
  );
  const sendMessage = useCallback(
    async (
      text: string,
      mentions: ComposerMention[],
      clientNonce: string,
      imageHandling?: "file",
      draft?: { text: string; bindings: unknown[] },
      contextSourceIds?: string[],
      contextSources?: ContextSourceRef[],
    ) => {
      const initialBotTarget = activeBotId.current;
      const initialGroupTarget = activeGroupId.current;
      const originThreadKey = initialGroupTarget ?? initialBotTarget;
      if (!originThreadKey || sendingRef.current) return false;
      const editsAtSend = draftEdits.current;
      const attachments = attachmentsForThread(pendingAttachments, originThreadKey);
      const plan = resolveComposerSendPlan({
        text,
        mentions,
        hasAttachments: attachments.length > 0,
        hasContextSources: Boolean(contextSourceIds?.length),
      });
      if (plan.isNoOp) return false;
      const reroutedToGroup = Boolean(
        plan.rerouteGroupId && plan.rerouteGroupId !== initialGroupTarget,
      );
      const groupTarget = plan.rerouteGroupId ?? initialGroupTarget;
      const botTarget = reroutedToGroup ? undefined : initialBotTarget;
      const finishNotifyBot = groupTarget
        ? undefined
        : botsRef.current.find((bot) => bot.id === botTarget);
      if (
        plan.shouldSend &&
        (groupTarget ||
          (finishNotifyBot && resolveBotVoicePreferences(finishNotifyBot).notifyOnFinish))
      ) {
        const permissionRequest = requestBrowserNotificationPermission();
        if (permissionRequest) void permissionRequest.then(flushPendingBrowserNotifications);
      }
      const trimmed = plan.trimmed;
      const snapshotAtSend = activeSnapshotRef.current;
      // A turn is already running in this chat: the message joins the waiting queue instead of
      // the transcript, so asking the chat to follow now would scroll the reader to an end that
      // is about to stay exactly where it was. Only a message that really lands follows.
      const turnInFlight = activeThreadRuns(snapshotAtSend).some((run) => isActive(run.status));
      let followed = false;
      sendingRef.current = true;
      setSending(true);
      setSendError(null);
      clearReadBoundary();
      if (!turnInFlight) {
        setSentCount((count) => count + 1);
        followed = true;
      }
      // The record belongs to the chat the message actually goes to, which a group mention
      // can change; its own nonce and files let it be retried where it stands.
      const requestTarget = groupTarget ? { groupId: groupTarget } : { botId: botTarget! };
      const willQueue = plan.shouldSend && chatTurnInFlight(snapshotAtSend, requestTarget);
      const record: PendingSend | undefined = plan.shouldSend
        ? {
            nonce: clientNonce,
            threadKey: groupTarget ?? botTarget!,
            text: trimmed,
            attachments: attachments.map((pending) => ({
              id: pending.id,
              name: pending.file.name,
              mimeType:
                inferAttachmentMimeType(pending.file.name, pending.file.type) ||
                "application/octet-stream",
              size: pending.file.size,
              file: pending.file,
              width: pending.width,
              height: pending.height,
            })),
            status: "sending",
            ...(willQueue ? { queueing: true } : {}),
            createdAt: new Date().toISOString(),
            startedAt: performance.now(),
            ...(!reroutedToGroup && activeReplyTarget
              ? {
                  replyPreview: messageReplyPreview(
                    activeReplyTarget.blocks,
                    activeReplyTarget.role,
                    activeReplyTarget.botId,
                  ),
                }
              : {}),
            afterSeq:
              (groupTarget ?? botTarget) === (snapshotAtSend?.groupId ?? snapshotAtSend?.botId)
                ? Math.max(
                    -1,
                    ...(snapshotAtSend?.messages
                      .filter((message) => !message.id.startsWith("progress:"))
                      .map((message) => message.seq) ?? []),
                  )
                : undefined,
            request: {
              target: requestTarget,
              imageHandling: imageHandling ?? "confirm",
              ...(plan.mentionPayload.length ? { mentions: plan.mentionPayload } : {}),
              ...(!reroutedToGroup && activeReplyTarget?.id
                ? { replyToMessageId: activeReplyTarget.id }
                : {}),
              ...(!reroutedToGroup && activeReplyQuote ? { replyQuote: activeReplyQuote } : {}),
              ...(plan.shouldRunRoutines ? { routineIds: plan.routineIds } : {}),
              ...(contextSourceIds?.length ? { contextSourceIds } : {}),
              ...(contextSources?.length ? { contextSources } : {}),
              ...(draft ? { draftText: draft.text, draftBindings: draft.bindings } : {}),
            },
          }
        : undefined;
      if (record) {
        updatePendingSends((current) => [
          ...current.filter((send) => send.nonce !== clientNonce),
          record,
        ]);
      }
      // The reply left with this send: hide the chip now, and keep it in reach only in case
      // the draft is handed back below.
      if (activeReplyTarget) {
        repliesInFlight.current.set(clientNonce, {
          target: activeReplyTarget,
          quote: activeReplyQuote,
        });
        clearReply();
      } else {
        repliesInFlight.current.delete(clientNonce);
      }
      const dropDelayedSetup = () => {
        // Only after successful engagement so a failed upload/send keeps the setup card.
        if (initialBotTarget && focusPromptBotIdRef.current === initialBotTarget) {
          cancelFocusPrompt();
        }
      };
      // Keep the draft cleared once the submission is confirmed accepted.
      let accepted = false;
      try {
        if (!record) {
          if (!followed) setSentCount((count) => count + 1);
          if (plan.shouldRunRoutines) {
            await rpc.threads.sendWithRoutines({
              ...(groupTarget ? { groupId: groupTarget } : { botId: botTarget! }),
              clientNonce,
              routineIds: plan.routineIds,
            });
            accepted = true;
          }
          dropDelayedSetup();
          repliesInFlight.current.delete(clientNonce);
          revokePendingAttachmentPreviews(attachments);
          setPendingAttachments((current) =>
            current.filter((attachment) => !attachments.includes(attachment)),
          );
          setAttachmentNotice(null);
          if (reroutedToGroup && groupTarget) {
            navigate(`/app/g/${groupTarget}`);
            return true;
          }
          if (groupTarget && activeGroupId.current === groupTarget) {
            await refreshGroupThreadRef.current(groupTarget);
          } else if (botTarget && activeBotId.current === botTarget) {
            await refreshThreadRef.current(botTarget);
          }
          return true;
        }
        const sent = await deliverSend(record);
        accepted = true;
        // A busy chat keeps the message in its composer queue instead of the transcript:
        // the waiting strip takes over, so the temporary bubble steps aside for good.
        const queuedReceipt = sent?.queued === true;
        // Only a message that actually enters the transcript asks the chat to follow.
        if (!queuedReceipt && !followed) setSentCount((count) => count + 1);
        // The bubble steps aside for the message the receipt names. Without one there is
        // nothing to align it with, so it must not stay behind.
        patchPendingSend(
          clientNonce,
          queuedReceipt
            ? null
            : sent?.messageId
              ? { status: "accepted", messageId: sent.messageId, queueing: false }
              : null,
        );
        if (sent && !queuedReceipt && botTarget && activeBotId.current === botTarget) {
          updateSnapshot((current) =>
            applyThreadSendReceipt(
              current,
              {
                botId: botTarget,
                runId: sent.runId,
                taskId: sent.taskId,
              },
              terminalRunReceipts.current,
            ),
          );
        }
        dropDelayedSetup();
        repliesInFlight.current.delete(clientNonce);
        revokePendingAttachmentPreviews(attachments);
        // Keep files picked while this send was in flight.
        setPendingAttachments((current) =>
          current.filter((attachment) => !attachments.includes(attachment)),
        );
        if (queuedReceipt) {
          // Waiting in the queue left the transcript untouched, so there is nothing to
          // reload: the receipt names the waiting item, and that is all that changed.
          if (groupTarget) applyQueuedReceipt({ groupId: groupTarget }, sent?.queueItem);
          else if (botTarget) applyQueuedReceipt({ botId: botTarget }, sent?.queueItem);
          if (groupTarget && activeGroupId.current === groupTarget) setAttachmentNotice(null);
          if (botTarget && activeBotId.current === botTarget) setAttachmentNotice(null);
          return true;
        }
        // Refresh sidebar status even when a bot→group reroute navigates away below.
        void refreshBots().catch(() => undefined);
        if (reroutedToGroup && groupTarget) {
          navigate(`/app/g/${groupTarget}`);
          return true;
        }
        if (groupTarget && activeGroupId.current === groupTarget) setAttachmentNotice(null);
        if (botTarget && activeBotId.current === botTarget) setAttachmentNotice(null);
        if (groupTarget) void refreshGroupThreadRef.current(groupTarget).catch(() => undefined);
        else if (botTarget) void refreshThreadRef.current(botTarget).catch(() => undefined);
        return true;
      } catch (error) {
        const message = errorText(error, t`Failed to send message`);
        // The message keeps its own nonce and files, so a retry repeats the same submission
        // instead of creating another one. It only turns "failed" once the composer says it
        // cannot take it back, so a draft that does come back never flashes a failure.
        const isConfirmation = isImageInputConfirmation(error);
        if (record && !accepted) {
          patchPendingSend(clientNonce, {
            error: message,
            imageConfirmation: isConfirmation,
            queueing: false,
          });
        }
        // Offer the file resend only for the unchanged draft this send carried.
        const confirmation = isConfirmation && draftEdits.current === editsAtSend;
        const failure = { message, imageConfirmation: confirmation };
        if (
          reroutedToGroup &&
          groupTarget &&
          activeBotId.current === initialBotTarget &&
          activeGroupId.current === initialGroupTarget
        ) {
          setSendFailure(failure);
        } else if (groupTarget && activeGroupId.current === groupTarget) {
          setSendFailure(failure);
        } else if (botTarget && activeBotId.current === botTarget) {
          setSendFailure(failure);
        }
        return isConfirmation ? false : accepted;
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [
      activeReplyTarget?.id,
      activeReplyQuote,
      applyQueuedReceipt,
      clearReply,
      deliverSend,
      flushPendingBrowserNotifications,
      navigate,
      patchPendingSend,
      pendingAttachments,
      t,
      updatePendingSends,
    ],
  );
  /**
   * A failed send either goes back into the composer's own draft or stays in the transcript.
   * The composer decides, because it is the one that can tell if its draft is still free.
   */
  const settleSendOutcome = useCallback(
    (nonce: string, outcome: "restored" | "kept") => {
      const armed = repliesInFlight.current.get(nonce);
      repliesInFlight.current.delete(nonce);
      // The draft is back in the composer, so whatever it replied to is back on it too; a
      // message that stays in the transcript carries its own reply instead.
      if (outcome === "restored" && armed) {
        setReplyTarget(armed.target);
        setReplyQuote(armed.quote);
      }
      const record = pendingSendsRef.current.find((send) => send.nonce === nonce);
      if (!record || record.status === "accepted") return;
      if (outcome === "restored") {
        patchPendingSend(nonce, null);
        return;
      }
      patchPendingSend(nonce, { status: "failed", queueing: false });
      // The transcript owns the message now, so its files leave the composer with it.
      const files = record.attachments.map((attachment) => attachment.file);
      const owned = pendingAttachmentsRef.current.filter((attachment) =>
        files.includes(attachment.file),
      );
      if (!owned.length) return;
      revokePendingAttachmentPreviews(owned);
      setPendingAttachments((current) =>
        current.filter((attachment) => !files.includes(attachment.file)),
      );
    },
    [patchPendingSend],
  );
  /** Sends a failed message again from where it stands, with the same submission identity. */
  const retryPendingSend = useCallback(
    async (nonce: string, imageHandling?: "file") => {
      const record = pendingSendsRef.current.find(
        (send) => send.nonce === nonce && send.status === "failed",
      );
      if (!record || sendingRef.current) return;
      sendingRef.current = true;
      setSending(true);
      const attempt = imageHandling
        ? { ...record, request: { ...record.request, imageHandling } }
        : record;
      patchPendingSend(nonce, {
        status: "sending",
        error: undefined,
        imageConfirmation: false,
        request: attempt.request,
        queueing: chatTurnInFlight(activeSnapshotRef.current, attempt.request.target),
      });
      try {
        const sent = await deliverSend(attempt);
        const queuedReceipt = sent?.queued === true;
        patchPendingSend(
          nonce,
          queuedReceipt
            ? null
            : sent?.messageId
              ? { status: "accepted", messageId: sent.messageId, queueing: false }
              : null,
        );
        const target = record.request.target;
        if (queuedReceipt) {
          // The retry landed in the waiting queue: show it there, without reloading the chat.
          applyQueuedReceipt(target, sent?.queueItem);
          return;
        }
        if ("botId" in target) {
          if (sent && !queuedReceipt && activeBotId.current === target.botId) {
            updateSnapshot((current) =>
              applyThreadSendReceipt(
                current,
                { botId: target.botId, runId: sent.runId, taskId: sent.taskId },
                terminalRunReceipts.current,
              ),
            );
          }
          if (activeBotId.current === target.botId) {
            void refreshThreadRef.current(target.botId).catch(() => undefined);
          }
        } else if (activeGroupId.current === target.groupId) {
          void refreshGroupThreadRef.current(target.groupId).catch(() => undefined);
        }
        void refreshBots().catch(() => undefined);
      } catch (error) {
        patchPendingSend(nonce, {
          status: "failed",
          error: errorText(error, t`Failed to send message`),
          imageConfirmation: isImageInputConfirmation(error),
          queueing: false,
        });
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [applyQueuedReceipt, deliverSend, patchPendingSend, t],
  );
  /** Where the composer's queue calls go: the group or bot the reader is looking at. */
  const queueTarget = useCallback((): { botId: string } | { groupId: string } | null => {
    const group = activeGroupId.current;
    if (group) return { groupId: group };
    const bot = activeBotId.current;
    return bot ? { botId: bot } : null;
  }, []);
  const refreshQueueThread = useCallback(async () => {
    const group = activeGroupId.current;
    const bot = activeBotId.current;
    try {
      if (group) await refreshGroupThreadRef.current(group);
      else if (bot) await refreshThreadRef.current(bot);
    } catch {}
  }, []);
  /** Paper plane: deliver one waiting message into the live turn, or send it if idle. */
  const sendQueuedMessage = useCallback(
    async (item: QueuedMessage) => {
      const target = queueTarget();
      if (!target) return;
      setSendError(null);
      try {
        const outcome = await rpc.threads.queueSend({ ...target, id: item.id });
        if (outcome?.sent === false)
          toast.info(
            t`A scheduled task is using this bot right now. This message stays first in line and will send as soon as it finishes.`,
          );
      } catch (error) {
        setSendError(errorText(error, t`Failed to send message`));
      }
      await refreshQueueThread();
    },
    [queueTarget, refreshQueueThread, setSendError, t],
  );
  const removeQueuedMessage = useCallback(
    async (item: QueuedMessage) => {
      const target = queueTarget();
      if (!target) return;
      try {
        await rpc.threads.queueRemove({ ...target, id: item.id });
      } catch (error) {
        toast.error(errorText(error, t`Could not remove the waiting message`));
      }
      await refreshQueueThread();
    },
    [queueTarget, refreshQueueThread, t],
  );
  const reorderQueuedMessages = useCallback(
    async (ids: string[]) => {
      const target = queueTarget();
      if (!target) return;
      // Show the new order at once; the refresh below confirms it.
      updateSnapshot((current) => {
        if (!current?.queue) return current;
        const byId = new Map(current.queue.items.map((entry) => [entry.id, entry]));
        const items = ids.flatMap((id) => {
          const entry = byId.get(id);
          return entry ? [entry] : [];
        });
        if (items.length !== current.queue.items.length) return current;
        return { ...current, queue: { ...current.queue, items } };
      });
      try {
        await rpc.threads.queueReorder({ ...target, ids });
      } catch (error) {
        toast.error(errorText(error, t`Could not reorder the waiting messages`));
      }
      await refreshQueueThread();
    },
    [queueTarget, refreshQueueThread, t, updateSnapshot],
  );
  /** Pencil: take a waiting message back out of the queue and put its draft in the composer. */
  const withdrawQueuedMessage = useCallback(
    async (item: QueuedMessage) => {
      const target = queueTarget();
      if (!target) return;
      let withdrawn: QueuedMessage;
      try {
        withdrawn = (await rpc.threads.queueWithdraw({ ...target, id: item.id })).item;
      } catch (error) {
        toast.error(errorText(error, t`Could not edit the waiting message`));
        return;
      }
      const threadKey = activeGroupId.current ?? activeBotId.current;
      if (threadKey) {
        const restored: PendingAttachment[] = [];
        for (const attachment of withdrawn.attachments ?? []) {
          try {
            const content = await rpc.artifacts.getById({ artifactId: attachment.id });
            const binary = atob(content.contentBase64);
            const bytes = new Uint8Array(binary.length);
            for (let index = 0; index < binary.length; index += 1) {
              bytes[index] = binary.charCodeAt(index);
            }
            const mimeType = attachment.mimeType || "application/octet-stream";
            const file = new File([bytes], attachment.name, { type: mimeType });
            const pending: PendingAttachment = {
              id: attachment.id,
              threadKey,
              file,
              ...(mimeType.startsWith("image/") ? { previewUrl: URL.createObjectURL(file) } : {}),
              ...(attachment.width && attachment.height
                ? { width: attachment.width, height: attachment.height }
                : {}),
            };
            if (pending.previewUrl && !(pending.width && pending.height)) {
              const size = await measureImageFile(file).catch(() => null);
              if (size) {
                pending.width = size.width;
                pending.height = size.height;
              }
            }
            restored.push(pending);
          } catch {
            // The stored file is gone; the words still come back.
          }
        }
        if (restored.length) {
          const restoredKeys = new Set(
            restored.map((attachment) => `${attachment.threadKey}\n${attachment.id}`),
          );
          setPendingAttachments((current) => [
            ...current.filter(
              (attachment) => !restoredKeys.has(`${attachment.threadKey}\n${attachment.id}`),
            ),
            ...restored,
          ]);
        }
      }
      if (withdrawn.replyToMessageId) {
        const parent = activeSnapshotRef.current?.messages.find(
          (message) => message.id === withdrawn.replyToMessageId,
        );
        if (parent) {
          setReplyTarget(parent);
          setReplyQuote(withdrawn.replyQuote ?? null);
        }
      }
      const text = withdrawn.draftText ?? withdrawn.text;
      restoredDraftSequence.current += 1;
      setRestoredDraft({
        id: restoredDraftSequence.current,
        text,
        bindings: validateComposerMentionBindings(text, withdrawn.draftBindings ?? []),
        ...(withdrawn.contextSourceIds?.length
          ? { contextSourceIds: withdrawn.contextSourceIds }
          : {}),
      });
      setSendError(null);
      await refreshQueueThread();
    },
    [queueTarget, refreshQueueThread, setSendError, t],
  );
  const stopRun = useCallback(async () => {
    if (sending) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const botTarget = activeBotId.current;
      const groupTarget = activeGroupId.current;
      if (groupTarget) {
        setSendError(null);
        try {
          const stopped = await rpc.threads.stop({ groupId: groupTarget });
          if (stopped.cancelledPendingMessageCount) {
            const count = stopped.cancelledPendingMessageCount;
            toast.success(t`Stopped this conversation and cancelled ${count} pending messages.`);
          }
        } catch (error) {
          if (activeGroupId.current === groupTarget) {
            setSendError(errorText(error, t`Failed to stop`));
          }
          return;
        }
        // Clear run UI ahead of the run.cancelled event so refresh races with in-flight gets.
        if (activeGroupId.current === groupTarget) {
          updateSnapshot((prev) =>
            prev && prev.groupId === groupTarget ? clearActiveThreadRuns(prev) : prev,
          );
        }
        await refreshGroupThreadRef.current(groupTarget).catch(() => undefined);
        return;
      }
      if (!botTarget) return;
      setSendError(null);
      try {
        const stopped = await rpc.threads.stop({ botId: botTarget });
        if (stopped.cancelledPendingMessageCount) {
          const count = stopped.cancelledPendingMessageCount;
          toast.success(t`Stopped this conversation and cancelled ${count} pending messages.`);
        }
      } catch (error) {
        if (activeBotId.current === botTarget) {
          setSendError(errorText(error, t`Failed to stop`));
        }
        return;
      }
      // Clear local run/busy immediately rather than waiting for run.cancelled so a
      // superseded in-flight refresh (older cursor) cannot leave Stop enabled / Take control
      // blocked while the API is already idle.
      if (activeBotId.current === botTarget) {
        updateSnapshot((prev) =>
          !prev || (prev.botId !== botTarget && prev.botId) ? prev : clearActiveThreadRuns(prev),
        );
        const currentComputer = computerRef.current;
        if (currentComputer?.busyBotName) {
          commitComputer({ ...currentComputer, busyBotName: null });
        }
      }
      await refreshThreadRef.current(botTarget).catch(() => undefined);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [sending, t]);

  function dismissComposerError() {
    // The strip shows one message at a time, so only dismiss the run failure when it is the
    // one on screen; otherwise a live run would be silenced before it has even failed.
    const failedRunId = displayedRunErrorId;
    setSendError(null);
    if (failedRunId) {
      rememberSeenRunErrorId(failedRunId);
      setDismissedRunErrorIds((current) => new Set(current).add(failedRunId));
    }
  }

  return {
    activePendingAttachments,
    composerAttachments,
    pendingSends: transcriptPendingSends,
    settleSendOutcome,
    retryPendingSend,
    attachmentNotice,
    fileInputRef,
    onAttachmentPick,
    removeAttachment,
    replyTarget: activeReplyTarget,
    replyQuote: activeReplyQuote,
    setReplyTarget,
    setReplyQuote,
    clearReply,
    sending,
    sentCount,
    sendMessage,
    queuedMessages,
    queuePaused: activeSnapshot?.queue?.paused ?? false,
    restoredDraft,
    sendQueuedMessage,
    withdrawQueuedMessage,
    removeQueuedMessage,
    reorderQueuedMessages,
    stopRun,
    answerMessage,
    submitFeedback,
    sendError,
    setSendError,
    imageConfirmation,
    clearImageConfirmation,
    dismissedRunErrorIds,
    displayedRunError,
    displayedRunErrorId,
    handleRunErrorPresented,
    dismissComposerError,
    startFocusPrompt,
  };
}
