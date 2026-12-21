import { useLingui } from "@lingui/react/macro";
import type {
  Bot,
  ComputerStatus,
  FeedbackReason,
  FeedbackSentiment,
  LoginFieldInput,
  Me,
  ThreadMessage,
  ThreadSnapshot,
} from "@livingbot/contracts";
import { attachmentMaxBytes, attachmentMaxCount, attachmentSizeLabel } from "@livingbot/contracts";
import type { ComposerMention } from "@livingbot/core";
import {
  attachmentsForThread,
  inferAttachmentMimeType,
  isImageInputConfirmation,
  resolveComposerSendPlan,
} from "@livingbot/core";
import { messageReplyPreview } from "@livingbot/core/message-quote";
import { toast } from "@livingbot/ui-web";
import type { RefObject } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { uploadAttachment } from "../../lib/attachment-upload";
import {
  attachmentSignature,
  forgetStoredAttachments,
  readStoredAttachments,
  writeStoredAttachments,
} from "../../lib/attachment-store";
import { requestBrowserNotificationPermission } from "../../lib/browser-notifications";
import { setComposerUnsavedWork, setComposerFileThreads } from "../../lib/composer-draft";
import { scheduleFocusPrompt } from "../../lib/focus-prompt";
import { measureImageFile, rememberImageSize } from "../../lib/image-size";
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
  applyThreadSendReceipt,
  clearActiveThreadRuns,
  threadRunError,
} from "../../lib/thread-events";
import { errorText } from "../../lib/user-error";
import type { PendingAttachment } from "./chat-shared";
import type { useShellNavigation } from "./use-shell-navigation";

type ThreadRefresh = RefObject<(id: string) => Promise<ThreadSnapshot>>;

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
            previewUrl: record.mimeType.startsWith("image/")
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
          ...restored.filter((attachment) => !present.has(`${attachment.threadKey}\n${attachment.id}`)),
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
    ): Promise<boolean> => {
      const botId = activeBotId.current;
      const groupId = activeGroupId.current;
      if (!botId && !groupId) return false;
      try {
        await rpc.threads.feedback({
          ...(groupId ? { groupId } : { botId: botId! }),
          messageId: message.id,
          sentiment,
          reasons,
          ...(note ? { note } : {}),
        });
        return true;
      } catch (error) {
        setSendError(errorText(error, t`Could not save feedback`));
        return false;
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
        const previewUrl = mimeType.startsWith("image/") ? URL.createObjectURL(file) : undefined;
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
            // The transcript's copy of this picture is a new artifact, so carry the size over:
            // the bubble that replaces this one then keeps exactly the box it already had.
            if (attachment.width && attachment.height) {
              rememberImageSize(artifact.id, {
                width: attachment.width,
                height: attachment.height,
              });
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
          artifactIds: artifactIds.length ? artifactIds : undefined,
          replyToMessageId: send.request.replyToMessageId,
          replyQuote: send.request.replyQuote,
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
  const sendMessage = useCallback(
    async (
      text: string,
      mentions: ComposerMention[],
      clientNonce: string,
      imageHandling?: "file",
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
      });
      if (plan.isNoOp) return false;
      const reroutedToGroup = Boolean(
        plan.rerouteGroupId && plan.rerouteGroupId !== initialGroupTarget,
      );
      const groupTarget = plan.rerouteGroupId ?? initialGroupTarget;
      const botTarget = reroutedToGroup ? undefined : initialBotTarget;
      if (
        plan.shouldSend &&
        (groupTarget || botsRef.current.find((bot) => bot.id === botTarget)?.notifyOnFinish)
      ) {
        const permissionRequest = requestBrowserNotificationPermission();
        if (permissionRequest) void permissionRequest.then(flushPendingBrowserNotifications);
      }
      const trimmed = plan.trimmed;
      const snapshotAtSend = activeSnapshotRef.current;
      sendingRef.current = true;
      setSending(true);
      setSendError(null);
      clearReadBoundary();
      setSentCount((count) => count + 1);
      // The record belongs to the chat the message actually goes to, which a group mention
      // can change; its own nonce and files let it be retried where it stands.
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
              target: groupTarget ? { groupId: groupTarget } : { botId: botTarget! },
              imageHandling: imageHandling ?? "confirm",
              ...(plan.mentionPayload.length ? { mentions: plan.mentionPayload } : {}),
              ...(!reroutedToGroup && activeReplyTarget?.id
                ? { replyToMessageId: activeReplyTarget.id }
                : {}),
              ...(!reroutedToGroup && activeReplyQuote ? { replyQuote: activeReplyQuote } : {}),
              ...(plan.shouldRunRoutines ? { routineIds: plan.routineIds } : {}),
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
        // The bubble steps aside for the message the receipt names. Without one there is
        // nothing to align it with, so it must not stay behind.
        patchPendingSend(
          clientNonce,
          sent?.messageId ? { status: "accepted", messageId: sent.messageId } : null,
        );
        if (sent && botTarget && activeBotId.current === botTarget) {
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
          patchPendingSend(clientNonce, { error: message, imageConfirmation: isConfirmation });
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
      patchPendingSend(nonce, { status: "failed" });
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
      });
      try {
        const sent = await deliverSend(attempt);
        patchPendingSend(
          nonce,
          sent?.messageId ? { status: "accepted", messageId: sent.messageId } : null,
        );
        const target = record.request.target;
        if ("botId" in target) {
          if (sent && activeBotId.current === target.botId) {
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
        });
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [deliverSend, patchPendingSend, t],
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
    pendingSends: visiblePendingSends,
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
