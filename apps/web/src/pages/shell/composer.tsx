import { useLingui } from "@lingui/react/macro";
import type { AgentSkillCatalogEntry, QueuedMessage, ThreadMessage } from "@livingbot/contracts";
import { INLINE_VISUAL_REFERENCE_EVENT } from "@livingbot/contracts";
import type { ComposerMention, ComposerMentionRange, SlashActionId } from "@livingbot/core";
import {
  bindComposerMention,
  clampMentionHighlightIndex,
  composerMentionQuery,
  composerMentionsForPrompt,
  composerSelectedMentions,
  mentionChipKey,
  newClientId,
  replyAttachment,
  resolveComposerMentionEdit,
  resolveMentionPickerKey,
  SLASH_ACTIONS,
  serializeComposerPrompt,
  truncateSlashDescription,
  updateComposerMentionBindings,
  validateComposerMentionBindings,
} from "@livingbot/core";
import { Button } from "@livingbot/ui-web";
import { ArrowUp, Box, Globe, Loader2, Paperclip, Plus, Settings, Square, X } from "lucide-react";
import type { ClipboardEvent, DragEvent, RefObject } from "react";
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DictationControls,
  DictationStrip,
  useClickDictation,
} from "../../components/composer/DictationInput";
import { ImageLightbox } from "../../components/ImageLightbox";
import type { ArtifactTarget } from "../../lib/artifact-open";
import { attachmentPickerAccept } from "../../lib/attachment-picker-accept";
import { useCallSession } from "../../lib/call-session";
import {
  beginComposerDraftSubmission,
  flushComposerDrafts,
  queueComposerDraft,
  readComposerDraft,
  readComposerDraftBindings,
  settleComposerDraftSubmission,
  subscribeComposerDraftAccepted,
} from "../../lib/composer-draft";
import type { ComposerEditKind, ComposerSnapshot } from "../../lib/composer-history";
import { ComposerHistory, caretBefore, editKind } from "../../lib/composer-history";
import {
  imageFilesFromHtml,
  isFileDrag,
  isPictureFile,
  withSniffedImageType,
} from "../../lib/pending-attachments";
import { CHAT_COLUMN_PADDING } from "../../lib/transcript-layout";
import { ComposerReplyPreview } from "./chat-context";
import type { PendingAttachment } from "./chat-shared";
import { previewMessageText } from "./chat-shared";
import { ComposerError } from "./composer-error";
import {
  ComposerChip,
  ComposerMentionHighlights,
  MentionOptionIcon,
  slashActionLabel,
} from "./composer-mentions";
import {
  ContextSourceChips,
  ContextSourcePicker,
  ContextSourceTrigger,
  type ContextSourceTarget,
  useComposerContextSources,
} from "./context-sources";
import { PendingQueue } from "./pending-queue";
import type { QueueStripItem } from "./pending-queue";
import { useComposerLayout } from "./use-composer-layout";
import { useComposerWebSearch } from "./use-composer-web-search";

const ATTACHMENT_ACCEPT = attachmentPickerAccept(navigator.userAgent);
const COMPOSER_TEXT = "rk-scroll whitespace-pre-wrap break-words px-0.5 py-0.5 text-body1";
const NO_QUEUED_MESSAGES: readonly QueueStripItem[] = [];
export const Composer = memo(function Composer({
  artifactTarget,
  activeName,
  targetLabel,
  running,
  disabled,
  pendingAttachments,
  attachmentNotice,
  sendError,
  imageConfirmation,
  onDraftEdited,
  onOpenModels,
  onOpenConnections,
  runError,
  runErrorId,
  runErrorTaskName,
  onRunErrorPresented,
  onDismissError,
  sending,
  fileInputRef,
  onAttachmentPick,
  onRemoveAttachment,
  onSend,
  onSendOutcome,
  onStop,
  dictationTranscribe,
  replyTarget,
  replyQuote,
  replyTargetName,
  onClearReply,
  mentionTargets,
  agentSkills,
  onSlashOpen,
  onSlashAction,
  contextSourceTarget,
  webSearchConversationId,
  draftKey,
  enterToSend,
  queuedMessages,
  restoredDraft,
  onQueueSend,
  onQueueWithdraw,
  onQueueRemove,
  onQueueReorder,
}: {
  activeName?: string;
  targetLabel?: string;
  running: boolean;
  disabled?: boolean;
  pendingAttachments: PendingAttachment[];
  attachmentNotice: string | null;
  sendError: string | null;
  imageConfirmation?: boolean;
  onDraftEdited?: () => void;
  onOpenModels: () => void;
  onOpenConnections: () => void;
  runError: string | null;
  runErrorId: string | null;
  runErrorTaskName?: string;
  onRunErrorPresented: (runId: string) => void;
  onDismissError: () => void;
  sending: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onAttachmentPick: (files: FileList | readonly File[] | null) => boolean;
  onRemoveAttachment: (attachment: PendingAttachment) => void;
  onSend: (
    text: string,
    mentions: ComposerMention[],
    clientNonce: string,
    imageHandling?: "file",
    draft?: { text: string; bindings: unknown[] },
  ) => Promise<boolean>;
  /**
   * Tells the shell whether this composer took a failed message back into its draft. Without
   * it the message must stay in the transcript, retryable from there.
   */
  onSendOutcome?: (nonce: string, outcome: "restored" | "kept") => void;
  onStop: () => Promise<void>;
  /** Hold-to-talk falls back to the voice provider's transcription; undefined while unknown. */
  dictationTranscribe?: boolean;
  artifactTarget: ArtifactTarget;
  replyTarget?: ThreadMessage | null;
  replyQuote?: string | null;
  replyTargetName?: string;
  onClearReply?: () => void;
  mentionTargets?: ComposerMention[];
  agentSkills?: AgentSkillCatalogEntry[];
  onSlashOpen?: () => void;
  onSlashAction?: (action: SlashActionId) => void;
  /** Private chat only: lets the composer pin 资料仓库 sources as the conversation's context. */
  contextSourceTarget?: ContextSourceTarget;
  /** The open conversation whose web search switch the composer pill flips. */
  webSearchConversationId?: string;
  draftKey: string;
  enterToSend: boolean;
  /** Messages waiting for the current turn to end, shown above the input. */
  queuedMessages?: readonly QueueStripItem[];
  /** A waiting message the pencil took back, to be placed in the composer. */
  restoredDraft?: { id: number; text: string; bindings: unknown[] } | null;
  onQueueSend?: (item: QueuedMessage) => void | Promise<void>;
  onQueueWithdraw?: (item: QueuedMessage) => void | Promise<void>;
  onQueueRemove?: (item: QueuedMessage) => void | Promise<void>;
  onQueueReorder?: (ids: string[]) => void | Promise<void>;
}) {
  const { t } = useLingui();
  const [composition, setComposition] = useState(() => ({
    text: readComposerDraft(draftKey),
    bindings: readComposerDraftBindings(draftKey),
  }));
  const draft = composition.text;
  const mentionBindings = composition.bindings;
  const compositionRef = useRef(composition);
  compositionRef.current = composition;
  /**
   * Undo steps for this draft. Kept out of React state: a step is only read when the reader
   * presses Cmd+Z, and re-rendering on every keystroke to store one would cost the typing.
   */
  const history = useRef<ComposerHistory | null>(null);
  const historyLog = () => (history.current ??= new ComposerHistory());
  useEffect(() => {
    const reference = (event: Event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
      if (disabled || typeof text !== "string" || !text.trim() || text.length > 96_000) return;
      const current = compositionRef.current.text;
      commitComposition({
        text: current ? `${current}\n\n${text}` : text,
        bindings: compositionRef.current.bindings,
      });
      onDraftEdited?.();
    };
    window.addEventListener(INLINE_VISUAL_REFERENCE_EVENT, reference);
    return () => window.removeEventListener(INLINE_VISUAL_REFERENCE_EVENT, reference);
  }, [draftKey, disabled, onDraftEdited]);
  const selectedMentions = useMemo(
    () => composerSelectedMentions(mentionBindings),
    [mentionBindings],
  );
  const editSelections = useRef<ComposerMentionRange[]>([]);
  function rememberSelection(field: HTMLTextAreaElement) {
    editSelections.current = [
      { start: field.selectionStart, end: field.selectionEnd },
      ...editSelections.current,
    ].slice(0, 3);
  }
  function commitComposition(next: typeof composition, persist = true) {
    compositionRef.current = next;
    setComposition(next);
    editSelections.current = [];
    if (persist) queueComposerDraft(draftKey, next.text, next.bindings);
  }
  const dictationSelection = useRef<ComposerMentionRange | null>(null);
  function insertDictation(text: string) {
    if (!mountedRef.current || draftKeyRef.current !== draftKey) return;
    const current = compositionRef.current.text;
    const selection = dictationSelection.current ?? { start: current.length, end: current.length };
    const start = Math.min(selection.start, current.length);
    const end = Math.min(Math.max(start, selection.end), current.length);
    editSelections.current = [{ start, end }];
    const caret = start + text.length;
    pendingCaret.current = { start: caret, end: caret };
    updateDraft(current.slice(0, start) + text + current.slice(end), caret, caret);
    dictationSelection.current = null;
  }
  const [mentionQuery, setMentionQuery] = useState<string | null>(
    () =>
      composerMentionQuery(draft, draft.length, draft.length, mentionTargets, mentionBindings)
        ?.query ?? null,
  );
  const [mentionHighlightKey, setMentionHighlightKey] = useState<string | null>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(() => {
    const slashMatch = /^\/([^\n]*)$/.exec(draft);
    return slashMatch ? (slashMatch[1] ?? "") : null;
  });
  const onCall = useCallSession() !== null;
  const talk = useClickDictation({
    transcribe: dictationTranscribe,
    disabled: disabled || onCall,
    sessionKey: draftKey,
    onStart: () => {
      const field = textareaRef.current;
      const end = compositionRef.current.text.length;
      dictationSelection.current = {
        start: field?.selectionStart ?? end,
        end: field?.selectionEnd ?? end,
      };
    },
    onText: insertDictation,
  });
  const [selectedSkill, setSelectedSkill] = useState<AgentSkillCatalogEntry | null>(null);
  const contextSources = useComposerContextSources(contextSourceTarget);
  const webSearch = useComposerWebSearch(webSearchConversationId);
  const editRevision = useRef(0);
  useEffect(
    () =>
      subscribeComposerDraftAccepted(draftKey, (text) => {
        if (compositionRef.current.text === text)
          commitComposition({ text: "", bindings: [] }, false);
        history.current?.reset();
        setMentionQuery(null);
        setSlashQuery(null);
      }),
    [draftKey],
  );
  const retryNonce = useRef<string | null>(null);
  const replyId = replyTarget?.id ?? null;
  const quote = replyTarget ? (replyQuote ?? null) : null;
  const previousReply = useRef({ id: replyId, quote });
  useEffect(() => {
    if (previousReply.current.id !== replyId || previousReply.current.quote !== quote) {
      editRevision.current += 1;
      retryNonce.current = null;
      previousReply.current = { id: replyId, quote };
      onDraftEdited?.();
    }
  }, [replyId, quote, onDraftEdited]);
  const {
    textareaRef,
    mirrorRef,
    attachButtonRef,
    composerActionsRef,
    composerBarRef,
    composerFieldRef,
    composerLeftRef,
  } = useComposerLayout(draft);
  const pendingCaret = useRef<ComposerMentionRange | null>(null);
  const completedSelection = useRef<number | null>(null);
  // A waiting message taken back with the pencil lands in the composer as an editable draft.
  const appliedRestoredDraft = useRef<string | null>(null);
  useEffect(() => {
    if (!restoredDraft) return;
    const key = `${draftKey}:${restoredDraft.id}`;
    if (appliedRestoredDraft.current === key) return;
    appliedRestoredDraft.current = key;
    const bindings = validateComposerMentionBindings(restoredDraft.text, restoredDraft.bindings);
    history.current?.reset();
    markEdited();
    commitComposition({ text: restoredDraft.text, bindings }, true);
    setSelectedSkill(null);
    setMentionQuery(null);
    setMentionHighlightKey(null);
    setSlashQuery(null);
    const end = restoredDraft.text.length;
    pendingCaret.current = { start: end, end };
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(end, end);
    });
  }, [draftKey, restoredDraft, textareaRef]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      // A hidden textarea cannot receive the key, so dictate's only exit while
      // recording is here; the bars finish with a click, never a stray close.
      if (event.key === "Escape" && talk.recording) {
        event.preventDefault();
        talk.cancel();
        return;
      }
      if (
        (!event.metaKey && !event.ctrlKey) ||
        !event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== "m"
      )
        return;
      if (!talk.recording && !composerBarRef.current?.contains(document.activeElement)) return;
      if (disabled || onCall || talk.transcribing) return;
      event.preventDefault();
      talk.toggle();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [
    talk.toggle,
    talk.recording,
    talk.cancel,
    talk.transcribing,
    disabled,
    onCall,
    composerBarRef,
  ]);

  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    const selection = pendingCaret.current;
    pendingCaret.current = null;
    completedSelection.current = selection.start === selection.end ? selection.start : null;
    textareaRef.current?.setSelectionRange(selection.start, selection.end);
    textareaRef.current?.focus();
  });
  const [replyAnnouncement, setReplyAnnouncement] = useState("");
  // What the live region currently holds — a send disarming the reply clears
  // "reply" text, while an explicit cancel must keep "Reply cancelled".
  const replyAnnouncementKind = useRef<"reply" | "cancelled" | null>(null);
  const prevReplyTarget = useRef<ThreadMessage | null>(null);
  const mentionListboxId = useId();
  const dragDepth = useRef(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [fileDragActive, setFileDragActive] = useState(false);
  /** Files that arrived but are still being read; their own chips replace these. */
  const [incoming, setIncoming] = useState<readonly { key: string; name: string }[]>([]);
  /** The pending picture the reader asked to see at full size. */
  const [previewing, setPreviewing] = useState<PendingAttachment | null>(null);
  useEffect(() => {
    // The transparent padding passes ordinary clicks through, but remains a file drop target.
    let depth = 0;
    const enter = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event.dataTransfer)) return;
      depth += 1;
      setFileDragActive(true);
    };
    const finish = () => {
      depth = 0;
      dragDepth.current = 0;
      setFileDragActive(false);
      setDraggingFiles(false);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) finish();
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", finish);
    window.addEventListener("dragend", finish);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", finish);
      window.removeEventListener("dragend", finish);
    };
  }, []);
  const canSend =
    draft.trim().length > 0 || selectedSkill !== null || pendingAttachments.length > 0;

  function markEdited() {
    onDraftEdited?.();
    editRevision.current += 1;
    retryNonce.current = null;
  }

  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  const mountedRef = useRef(true);
  const loadedDraftKey = useRef(draftKey);
  // The shell keeps the editor mounted while changing its conversation.
  // Restore that conversation's draft before paint and discard transient edits.
  useLayoutEffect(() => {
    if (loadedDraftKey.current === draftKey) return;
    // The chat being left still owes its last keystrokes to storage.
    flushComposerDrafts();
    loadedDraftKey.current = draftKey;
    const text = readComposerDraft(draftKey);
    commitComposition({ text, bindings: readComposerDraftBindings(draftKey) }, false);
    // Steps taken in the chat being left would put its words into this one.
    history.current?.reset();
    setMentionQuery(null);
    setMentionHighlightKey(null);
    setSlashQuery(null);
    setSelectedSkill(null);
    retryNonce.current = null;
    editRevision.current += 1;
    pendingCaret.current = null;
    completedSelection.current = null;
    dictationSelection.current = null;
    dragDepth.current = 0;
    setDraggingFiles(false);
    setFileDragActive(false);
  }, [draftKey]);
  useEffect(() => {
    mountedRef.current = true;
    // A reload keeps what was typed, even within the moment between two saves.
    const flush = () => flushComposerDrafts();
    window.addEventListener("pagehide", flush);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  function pickFiles(files: readonly File[]) {
    if (!files.length) return false;
    if (!onAttachmentPick(files)) return false;
    markEdited();
    return true;
  }

  /**
   * The files a pick, a drop or a paste handed over, named on screen the moment they arrive.
   * A picture's type is read from its bytes first, and the ones inlined in pasted HTML have to
   * be unpacked: a composer that looks unchanged until that finishes reads as a paste that
   * did nothing.
   */
  async function acceptFiles(files: readonly File[], inlined: readonly File[] = []) {
    const all = [...files, ...inlined];
    if (!all.length) return { accepted: false, pictures: [] as File[] };
    setIncoming(all.map((file) => ({ key: newClientId(), name: file.name })));
    try {
      const pasted = await Promise.all([...files.map(withSniffedImageType), ...inlined]);
      // A spreadsheet region arrives as a picture of it, its cells, and a nameless marker
      // file. The picture speaks for all of it, so only pictures are offered.
      const pictures = pasted.filter(isPictureFile);
      return { accepted: pickFiles(pictures.length ? pictures : pasted), pictures };
    } finally {
      setIncoming([]);
    }
  }

  /** Picks files, reading the type from their bytes when the clipboard left it blank. */
  async function pickAttachments(files: FileList | readonly File[] | null) {
    if (!files?.length) return false;
    return (await acceptFiles(Array.from(files))).accepted;
  }

  const knownMentions = [...(mentionTargets ?? []), ...selectedMentions];

  function snapshotAt(caret?: number): ComposerSnapshot {
    const current = compositionRef.current;
    return {
      text: current.text,
      bindings: current.bindings,
      caret: caret ?? textareaRef.current?.selectionStart ?? current.text.length,
    };
  }

  function updateDraft(
    nativeValue: string,
    nativeCaret = nativeValue.length,
    nativeEnd = nativeCaret,
    options: { composing?: boolean; history?: ComposerEditKind | "skip" } = {},
  ) {
    markEdited();
    const current = compositionRef.current;
    const kind = options.history ?? editKind(current.text, nativeValue);
    if (kind !== "skip")
      historyLog().record(snapshotAt(caretBefore(current.text, nativeValue)), kind);
    const hints = {
      before: editSelections.current,
      after: { start: nativeCaret, end: nativeEnd },
    };
    const edit = options.composing
      ? {
          text: nativeValue,
          bindings: updateComposerMentionBindings(
            current.text,
            nativeValue,
            current.bindings,
            hints,
          ),
          caret: null,
        }
      : resolveComposerMentionEdit(current.text, nativeValue, current.bindings, hints);
    const value = edit.text;
    const caret = edit.caret ?? nativeCaret;
    const end = edit.caret ?? nativeEnd;
    if (edit.caret !== null) pendingCaret.current = { start: caret, end };
    commitComposition({ text: value, bindings: edit.bindings });
    setMentionQuery(
      composerMentionQuery(value, caret, end, knownMentions, edit.bindings)?.query ?? null,
    );
    // `/` only at the start of the draft so forced skills expand (`Use skill:` / `/Name` prefix).
    const slashMatch = selectedSkill === null ? /^\/([^\n]*)$/.exec(value) : null;
    const nextSlash = slashMatch ? (slashMatch[1] ?? "") : null;
    if (nextSlash !== null && slashQuery === null) onSlashOpen?.();
    setSlashQuery(nextSlash);
  }

  /**
   * Puts back a step the reader walked away from. The text and the mention chips bound in it
   * come back together, with the caret where that change was made.
   */
  function applyHistory(direction: "undo" | "redo"): void {
    const log = historyLog();
    const current = snapshotAt();
    const next = direction === "undo" ? log.undo(current) : log.redo(current);
    if (!next) return;
    markEdited();
    pendingCaret.current = { start: next.caret, end: next.caret };
    commitComposition({ text: next.text, bindings: [...next.bindings] });
    setMentionQuery(null);
    setMentionHighlightKey(null);
    const slashMatch = selectedSkill === null ? /^\/([^\n]*)$/.exec(next.text) : null;
    setSlashQuery(slashMatch ? (slashMatch[1] ?? "") : null);
  }

  function insertMention(mention: ComposerMention) {
    const field = textareaRef.current;
    if (!field) return;
    const query = composerMentionQuery(
      draft,
      field.selectionStart,
      field.selectionEnd,
      knownMentions,
      mentionBindings,
    );
    if (!query || query.query !== mentionQuery) return;
    markEdited();
    const completion = bindComposerMention(draft, query, mention, mentionBindings);
    commitComposition({ text: completion.text, bindings: completion.bindings });
    setMentionQuery(null);
    setMentionHighlightKey(null);
    // Restore after React has committed the new controlled value.
    pendingCaret.current = { start: completion.caret, end: completion.caret };
  }

  function insertSkill(skill: AgentSkillCatalogEntry) {
    markEdited();
    setSelectedSkill(skill);
    commitComposition({ text: "", bindings: [] });
    setSlashQuery(null);
  }

  function runSlashAction(action: SlashActionId) {
    markEdited();
    commitComposition({ text: "", bindings: [] });
    setSlashQuery(null);
    onSlashAction?.(action);
  }

  function removeSkill() {
    markEdited();
    setSelectedSkill(null);
  }

  const mentionOptions = useMemo(() => {
    if (mentionQuery === null || !mentionTargets?.length) return [];
    const query = mentionQuery.trim().toLowerCase();
    return mentionTargets
      .filter((target) => !query || target.name.toLowerCase().startsWith(query))
      .slice(0, 10);
  }, [mentionQuery, mentionTargets]);

  useEffect(() => {
    setMentionHighlightKey(null);
  }, [mentionQuery]);

  const activeMentionIndex = clampMentionHighlightIndex(
    mentionOptions.findIndex((mention) => mentionChipKey(mention) === mentionHighlightKey),
    mentionOptions.length,
  );
  const mentionPickerOpen = mentionOptions.length > 0;
  const activeMentionOptionId = mentionPickerOpen
    ? `${mentionListboxId}-option-${activeMentionIndex}`
    : undefined;

  const slashSkillOptions = useMemo(() => {
    if (slashQuery === null) return [];
    const query = slashQuery.trim().toLowerCase();
    const skills = agentSkills ?? [];
    return skills
      .filter((skill) => {
        if (!query) return true;
        return (
          skill.name.toLowerCase().includes(query) ||
          skill.description.toLowerCase().includes(query)
        );
      })
      .slice(0, 8);
  }, [agentSkills, slashQuery]);

  const slashActionOptions = useMemo(() => {
    if (slashQuery === null) return [];
    const query = slashQuery.trim().toLowerCase();
    return SLASH_ACTIONS.filter((action) => !query || action.label.toLowerCase().includes(query));
  }, [slashQuery]);

  const showSlashPicker =
    slashQuery !== null &&
    mentionQuery === null &&
    (slashSkillOptions.length > 0 || slashActionOptions.length > 0);

  async function send(imageHandling?: "file") {
    if (!canSend || sending || disabled) return;
    const revision = editRevision.current;
    const clientNonce = retryNonce.current ?? newClientId();
    retryNonce.current = null;
    const submitted = compositionRef.current;
    const text = serializeComposerPrompt(submitted.text, selectedSkill);
    const mentions = composerMentionsForPrompt(submitted.text, selectedSkill, submitted.bindings);
    // Nothing may land on the device after the send takes the draft over.
    flushComposerDrafts();
    const submission = beginComposerDraftSubmission(draftKey, draft);
    commitComposition({ text: "", bindings: [] }, false);
    // A sent message is gone from the composer: undo must not pull it back into the next one.
    historyLog().reset();
    setMentionQuery(null);
    setMentionHighlightKey(null);
    setSlashQuery(null);
    setSelectedSkill(null);
    try {
      const accepted =
        (await onSend(text, mentions, clientNonce, imageHandling, {
          text: submitted.text,
          bindings: submitted.bindings,
        })) !== false;
      settleComposerDraftSubmission(draftKey, submission, accepted);
      if (accepted) return;
    } catch {
      settleComposerDraftSubmission(draftKey, submission, false);
      // A rejected callback leaves acceptance unknown; do not restore a possible send.
      return;
    }
    // Restore only an untouched draft, retaining its nonce for an unchanged retry. A draft
    // that cannot come back here leaves the message in the transcript to be retried there.
    if (
      !mountedRef.current ||
      draftKeyRef.current !== draftKey ||
      editRevision.current !== revision
    ) {
      onSendOutcome?.(clientNonce, "kept");
      return;
    }
    retryNonce.current = clientNonce;
    commitComposition(submitted, false);
    setSelectedSkill(selectedSkill);
    onSendOutcome?.(clientNonce, "restored");
  }

  function handleDragEnter(event: DragEvent<HTMLFieldSetElement>) {
    const dataTransfer = event.dataTransfer;
    if (!isFileDrag(dataTransfer)) return;
    event.preventDefault();
    if (disabled) {
      dragDepth.current = 0;
      setDraggingFiles(false);
      return;
    }
    dragDepth.current += 1;
    setDraggingFiles(true);
  }

  function handleDragOver(event: DragEvent<HTMLFieldSetElement>) {
    const dataTransfer = event.dataTransfer;
    if (!isFileDrag(dataTransfer)) return;
    event.preventDefault();
    dataTransfer.dropEffect = disabled ? "none" : "copy";
    if (disabled) {
      dragDepth.current = 0;
      setDraggingFiles(false);
      return;
    }
    setDraggingFiles(true);
  }

  function handleDragLeave(event: DragEvent<HTMLFieldSetElement>) {
    if (!isFileDrag(event.dataTransfer)) return;
    if (disabled) {
      dragDepth.current = 0;
      setDraggingFiles(false);
      return;
    }
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDraggingFiles(false);
  }

  function handleDrop(event: DragEvent<HTMLFieldSetElement>) {
    const dataTransfer = event.dataTransfer;
    if (!isFileDrag(dataTransfer)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDraggingFiles(false);
    if (!disabled) void pickAttachments(dataTransfer.files);
  }

  async function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const clipboardData = event.clipboardData;
    if (disabled || !clipboardData) return;
    const text = clipboardData.getData("text/plain");
    const dropped = Array.from(clipboardData.files);
    // Copying a picture out of a browser or a document hands over no file, only HTML with the
    // picture inlined. When there is no text either, that picture is the whole paste.
    const inlined =
      dropped.length || text.trim() ? [] : imageFilesFromHtml(clipboardData.getData("text/html"));
    if (!dropped.length && !inlined.length) return;
    event.preventDefault();
    // React clears `currentTarget` and the browser clears the clipboard once this yields,
    // so everything the paste needs is read before the first await.
    const textarea = event.currentTarget;
    const { accepted, pictures } = await acceptFiles(dropped, inlined);
    if (accepted && pictures.length) return;
    if (!text) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    rememberSelection(textarea);
    updateDraft(
      `${draft.slice(0, start)}${text}${draft.slice(end)}`,
      start + text.length,
      undefined,
      {
        // One paste is one step, however long the text it brought.
        history: "replace",
      },
    );
    const caret = start + text.length;
    window.requestAnimationFrame(() => {
      textareaRef.current?.setSelectionRange(caret, caret);
    });
  }

  const showComposerPlaceholder = draft.length === 0 && selectedSkill === null;

  const replyName = replyTarget ? (replyTargetName ?? previewMessageText(replyTarget)) : "";
  const replyNameRef = useRef(replyName);
  replyNameRef.current = replyName;
  const announceTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(announceTimer.current), []);

  // Arming or retargeting a reply unmounts the control that started it, so
  // focus would drop to <body>; announce on start and when the target changes.
  // The timer lives in a ref: a same-id rerender (e.g. the display name
  // resolving after arming) must not cancel the pending announcement.
  useEffect(() => {
    const prev = prevReplyTarget.current;
    prevReplyTarget.current = replyTarget ?? null;
    if (!replyTarget) {
      // Cancel (or send) within the delay must not let a stale "Replying to"
      // overwrite the cancel announcement — kill the pending timer.
      window.clearTimeout(announceTimer.current);
      // A send disarms the reply without touching the region — drop the stale
      // "Replying to" so it cannot linger or re-announce. An explicit cancel
      // sets "Reply cancelled" in the same event, so only clear "reply" text.
      if (replyAnnouncementKind.current === "reply") {
        replyAnnouncementKind.current = null;
        setReplyAnnouncement("");
      }
      return;
    }
    if (!prev || prev.id !== replyTarget.id) {
      textareaRef.current?.focus();
      // Clear-then-set so a switch between same-author targets re-announces —
      // identical live-region text would otherwise be a no-op.
      setReplyAnnouncement("");
      replyAnnouncementKind.current = null;
      window.clearTimeout(announceTimer.current);
      announceTimer.current = window.setTimeout(() => {
        replyAnnouncementKind.current = "reply";
        setReplyAnnouncement(t`Replying to ${replyNameRef.current}`);
      }, 50);
    }
  }, [replyTarget, replyName, t]);

  const groupNoMentionHint =
    "groupId" in artifactTarget &&
    draft.trim().length > 0 &&
    !/@\S/.test(draft) &&
    !selectedMentions.some((mention) => mention.kind === "bot" || mention.kind === "everyone");
  return (
    <fieldset
      aria-label={t`Message composer`}
      data-dragging={draggingFiles ? "files" : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relative z-30 m-0 min-w-0 border-0 pb-0 pt-0 ${CHAT_COLUMN_PADDING} rk-chat-column--composer [&>*]:pointer-events-auto ${fileDragActive ? "pointer-events-auto" : "pointer-events-none"} ${
        draggingFiles ? "rounded-[14px] ring-2 ring-inset ring-ring" : ""
      }`}
    >
      <div role="status" data-testid="composer-announcement" className="sr-only">
        {replyAnnouncement}
      </div>
      <ComposerError
        sendError={sendError}
        imageConfirmation={imageConfirmation}
        onSendAsFile={imageConfirmation && !sending ? () => void send("file") : undefined}
        runError={runError}
        runErrorId={runErrorId}
        runErrorTaskName={runErrorTaskName}
        onRunErrorPresented={onRunErrorPresented}
        onOpenModels={onOpenModels}
        onOpenConnections={onOpenConnections}
        onDismissError={onDismissError}
        onStopUnresolved={"botId" in artifactTarget && !running ? onStop : undefined}
        textareaRef={textareaRef}
      />
      <PendingQueue
        items={queuedMessages ?? NO_QUEUED_MESSAGES}
        onSend={(item) => void onQueueSend?.(item)}
        onWithdraw={(item) => void onQueueWithdraw?.(item)}
        onRemove={(item) => void onQueueRemove?.(item)}
        onReorder={(ids) => void onQueueReorder?.(ids)}
      />
      {replyTarget ? (
        <ComposerReplyPreview
          author={replyName}
          text={previewMessageText(replyTarget)}
          quote={replyQuote}
          attachment={replyAttachment(replyTarget.blocks)}
          target={artifactTarget}
          onDismiss={() => {
            replyAnnouncementKind.current = "cancelled";
            window.clearTimeout(announceTimer.current);
            onClearReply?.();
            setReplyAnnouncement(t`Reply cancelled`);
            textareaRef.current?.focus();
          }}
        />
      ) : null}
      {attachmentNotice ? (
        <div className="mb-3 rounded-[14px] border border-warning/40 bg-warning/10 px-4 py-2 text-[13px] text-warning">
          {attachmentNotice}
        </div>
      ) : null}
      <ImageLightbox
        src={previewing?.previewUrl}
        name={previewing?.file.name ?? ""}
        open={previewing !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewing(null);
        }}
      />
      {mentionPickerOpen ? (
        <div
          id={mentionListboxId}
          role="listbox"
          aria-label={t`Mentions`}
          data-testid="mention-picker"
          className="mb-2 overflow-hidden rounded-[14px] border border-border bg-muted animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none"
        >
          {mentionOptions.map((mention, index) => {
            const optionId = `${mentionListboxId}-option-${index}`;
            const highlighted = index === activeMentionIndex;
            return (
              <button
                id={optionId}
                key={mentionChipKey(mention)}
                type="button"
                role="option"
                aria-selected={highlighted}
                aria-label={t`@${mention.name}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertMention(mention)}
                // Opening the list under a stationary pointer must not steal the keyboard highlight.
                onMouseMove={() => setMentionHighlightKey(mentionChipKey(mention))}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-accent ${
                  highlighted ? "bg-accent" : ""
                }`}
              >
                <MentionOptionIcon mention={mention} />
                <span className="min-w-0">
                  <span dir="auto" className="block text-[14px] text-foreground">
                    @{mention.name}
                  </span>
                  {mention.subtitle ? (
                    <span dir="auto" className="block truncate text-[12.5px] text-muted-foreground">
                      {mention.subtitle}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {showSlashPicker ? (
        <div
          data-testid="slash-picker"
          className="mb-2 overflow-hidden rounded-[14px] border border-border bg-muted"
        >
          {slashSkillOptions.map((skill) => (
            <button
              key={skill.id}
              type="button"
              aria-label={t`Skill ${skill.name}`}
              onClick={() => insertSkill(skill)}
              className="flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-accent"
            >
              <Box size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span dir="auto" className="block text-[14px] text-foreground">
                  {skill.name}
                </span>
                <span dir="auto" className="block truncate text-[12.5px] text-muted-foreground">
                  {truncateSlashDescription(skill.description)}
                </span>
              </span>
            </button>
          ))}
          {slashActionOptions.map((action) => {
            const label = slashActionLabel(action.id);
            return (
              <button
                key={action.id}
                type="button"
                aria-label={label}
                onClick={() => runSlashAction(action.id)}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-accent"
              >
                <Settings size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />
                <span className="text-[14px] text-foreground">{label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <ContextSourcePicker controller={contextSources} />
      {groupNoMentionHint ? (
        <div
          data-testid="composer-no-mention-hint"
          className="pointer-events-none mb-1.5 text-center text-xs text-muted-foreground"
        >
          未 @ 任何 Bot，本条只发送不唤醒
        </div>
      ) : null}
      <div
        ref={composerBarRef}
        data-testid="composer-bar"
        className="relative flex flex-col rounded-[22px] border border-border bg-background px-3 pb-2.5 pt-3 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_10px_28px_-18px_rgba(15,23,42,0.18)] transition-colors focus-within:border-input"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          className="hidden"
          onChange={(event) => void pickAttachments(event.target.files)}
        />
        {incoming.length || pendingAttachments.length ? (
          <div className="mb-2.5 flex flex-wrap gap-2">
            {pendingAttachments.map((attachment) => (
              <div
                key={attachment.id}
                className="flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1.5 text-[13px] text-foreground/75"
              >
                {attachment.previewUrl ? (
                  <button
                    type="button"
                    aria-label={t`Preview ${attachment.file.name}`}
                    onClick={() => setPreviewing(attachment)}
                    className="shrink-0 cursor-zoom-in rounded focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <img
                      src={attachment.previewUrl}
                      alt={attachment.file.name}
                      className="h-8 w-8 rounded bg-white object-cover"
                    />
                  </button>
                ) : (
                  <Paperclip size={14} strokeWidth={1.8} />
                )}
                <span className="max-w-[180px] truncate" dir="auto">
                  {attachment.file.name}
                </span>
                <button
                  type="button"
                  aria-label={t`Remove ${attachment.file.name}`}
                  onClick={() => {
                    markEdited();
                    onRemoveAttachment(attachment);
                  }}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X size={13} strokeWidth={2} />
                </button>
              </div>
            ))}
            {/* The same pill the file is about to get, so nothing moves when it arrives. */}
            {incoming.map((file) => (
              <div
                key={file.key}
                data-testid="composer-incoming"
                aria-busy="true"
                className="flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1.5 text-[13px] text-muted-foreground"
              >
                <Loader2 size={14} strokeWidth={1.8} className="animate-spin" />
                <span className="max-w-[180px] truncate" dir="auto">
                  {file.name}
                </span>
                <span className="sr-only">{t`Processing`}</span>
              </div>
            ))}
          </div>
        ) : null}
        <div
          ref={composerFieldRef}
          data-testid="composer-field"
          className="flex min-w-0 flex-wrap items-end gap-1.5 px-1.5"
        >
          <ContextSourceChips controller={contextSources} />
          {selectedSkill ? (
            <ComposerChip
              data-testid="skill-chip"
              icon={
                <Box size={13} strokeWidth={1.7} className="shrink-0 text-muted-foreground/70" />
              }
              label={selectedSkill.name}
              removeLabel={t`Remove skill ${selectedSkill.name}`}
              onRemove={removeSkill}
            />
          ) : null}
          <div className="relative min-w-[8rem] flex-1">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => {
                completedSelection.current = null;
                const native = event.nativeEvent as InputEvent;
                updateDraft(
                  event.target.value,
                  event.target.selectionStart,
                  event.target.selectionEnd,
                  {
                    composing: native.isComposing,
                    // Text dropped or pasted in is one step, however long it is.
                    ...(native.inputType === "insertFromPaste" ||
                    native.inputType === "insertFromDrop"
                      ? { history: "replace" as const }
                      : {}),
                  },
                );
              }}
              onBeforeInput={(event) => {
                const inputType = (event.nativeEvent as InputEvent | undefined)?.inputType;
                // Menu undo, a trackpad gesture or the mobile keyboard's own undo: the browser
                // would put back text this composer no longer holds, so its step is ours.
                if (inputType === "historyUndo" || inputType === "historyRedo") {
                  event.preventDefault();
                  applyHistory(inputType === "historyUndo" ? "undo" : "redo");
                  return;
                }
                rememberSelection(event.currentTarget);
              }}
              onSelect={(event) => {
                const field = event.currentTarget;
                if (pendingCaret.current !== null) return;
                rememberSelection(field);
                if (
                  completedSelection.current === field.selectionStart &&
                  field.selectionStart === field.selectionEnd
                )
                  return;
                completedSelection.current = null;
                setMentionQuery(
                  composerMentionQuery(
                    field.value,
                    field.selectionStart,
                    field.selectionEnd,
                    knownMentions,
                    mentionBindings,
                  )?.query ?? null,
                );
              }}
              onPaste={handlePaste}
              onKeyDown={(event) => {
                rememberSelection(event.currentTarget);
                if (talk.recording !== null) return;
                const key = event.key.toLowerCase();
                if (
                  (event.metaKey || event.ctrlKey) &&
                  !event.altKey &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229 &&
                  (key === "z" || key === "y")
                ) {
                  // A controlled textarea keeps no usable undo of its own, so this editor
                  // answers for it: the browser's step would restore text React never had.
                  event.preventDefault();
                  applyHistory(event.shiftKey || key === "y" ? "redo" : "undo");
                  return;
                }
                if (event.key === "Backspace" && draft.length === 0 && selectedSkill !== null) {
                  event.preventDefault();
                  removeSkill();
                  return;
                }
                const action = resolveMentionPickerKey({
                  key: event.key,
                  shiftKey: event.shiftKey,
                  ctrlKey: event.ctrlKey,
                  metaKey: event.metaKey,
                  enterToSend,
                  isComposing: event.nativeEvent.isComposing || event.keyCode === 229,
                  optionCount: mentionOptions.length,
                  highlightedIndex: activeMentionIndex,
                });
                if (action.type === "complete") {
                  const mention = mentionOptions[action.index];
                  if (!mention) return;
                  event.preventDefault();
                  insertMention(mention);
                  return;
                }
                if (action.type === "move") {
                  event.preventDefault();
                  setMentionHighlightKey(mentionChipKey(mentionOptions[action.index]!));
                  return;
                }
                if (action.type === "dismiss") {
                  event.preventDefault();
                  completedSelection.current = event.currentTarget.selectionStart;
                  setMentionQuery(null);
                  setMentionHighlightKey(null);
                  return;
                }
                if (action.type === "send") {
                  event.preventDefault();
                  void send();
                  return;
                }
                if (
                  event.key !== "Escape" ||
                  event.repeat ||
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229 ||
                  event.shiftKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey
                )
                  return;
                // An open picker closes first; a held Escape never goes on to stop the reply.
                if (showSlashPicker) {
                  event.preventDefault();
                  setSlashQuery(null);
                  return;
                }
                if (running && !sending) {
                  event.preventDefault();
                  void onStop();
                }
              }}
              disabled={disabled}
              placeholder={
                showComposerPlaceholder
                  ? (targetLabel ?? (activeName ? t`Message ${activeName}` : t`Message…`))
                  : undefined
              }
              aria-label={targetLabel ?? (activeName ? t`Message ${activeName}` : t`Message`)}
              role="combobox"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded={mentionPickerOpen}
              aria-controls={mentionPickerOpen ? mentionListboxId : undefined}
              aria-activedescendant={activeMentionOptionId}
              name="chat-message"
              autoComplete="off"
              dir="auto"
              rows={1}
              inert={talk.recording !== null}
              className={`${COMPOSER_TEXT} block max-h-40 min-h-[52px] w-full resize-none overflow-y-auto bg-transparent text-transparent caret-foreground outline-none placeholder:text-muted-foreground selection:bg-ring/30 selection:text-transparent disabled:opacity-40 forced-colors:text-[CanvasText] ${talk.recording !== null ? "invisible" : ""}`}
            />
            <ComposerMentionHighlights
              ref={mirrorRef}
              text={draft}
              bindings={mentionBindings}
              targets={mentionTargets ?? []}
              className={`${COMPOSER_TEXT} pointer-events-none absolute inset-0 overflow-y-hidden text-foreground [unicode-bidi:plaintext] forced-colors:hidden ${disabled ? "opacity-40" : ""} ${talk.recording !== null ? "invisible" : ""}`}
            />
            {talk.recording !== null ? <DictationStrip talk={talk} /> : null}
          </div>
        </div>
        <div className="mt-1 flex min-w-0 items-center justify-between gap-2">
          <div
            ref={composerLeftRef}
            className="flex min-w-0 shrink items-center gap-1.5"
          >
            <Button
              ref={attachButtonRef}
              variant="ghost"
              size="icon"
              aria-label={t`Attach file`}
              disabled={disabled}
              onClick={() => fileInputRef.current?.click()}
              className="size-8 shrink-0 rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Plus size={18} strokeWidth={1.9} />
            </Button>
            {webSearch.visible ? (
              <button
                type="button"
                data-testid="composer-web-search"
                aria-pressed={webSearch.enabled}
                aria-label={t`Web search`}
                title={
                  webSearch.error ??
                  (webSearch.enabled
                    ? t`Web search is on for this conversation`
                    : t`Web search is off for this conversation`)
                }
                disabled={disabled || webSearch.pending}
                onClick={() => void webSearch.toggle()}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors disabled:opacity-50 ${
                  webSearch.enabled
                    ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                    : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                <Globe size={14} strokeWidth={1.8} aria-hidden="true" />
                {t`Web search`}
              </button>
            ) : null}
            {webSearch.error ? (
              <span role="alert" className="max-w-40 truncate text-[11px] text-destructive">
                {webSearch.error}
              </span>
            ) : null}
            <ContextSourceTrigger controller={contextSources} />
          </div>
          <div
            ref={composerActionsRef}
            className="flex shrink-0 items-center gap-1.5 justify-self-end"
          >
            {talk.recording?.locked ? (
              <DictationControls talk={talk} />
            ) : (
              <>
                <DictationControls talk={talk} disabled={disabled || onCall} />
                {/* A run in progress leaves only Stop until the draft can be sent, so an idle
                    Send never sits greyed next to it. */}
                {running ? (
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label={t`Stop`}
                    disabled={sending}
                    onClick={() => void onStop()}
                    className="size-8 rounded-full border border-border bg-muted text-foreground/80 shadow-sm transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <Square size={11} strokeWidth={0} fill="currentColor" />
                  </Button>
                ) : null}
                {!running || canSend ? (
                  <Button
                    size="icon"
                    aria-label={t`Send`}
                    disabled={sending || !canSend || disabled}
                    onClick={() => void send()}
                    className="size-8 shrink-0 rounded-full transition-transform active:scale-95 disabled:bg-primary-disabled disabled:text-foreground/30 disabled:opacity-100"
                  >
                    <ArrowUp size={16} strokeWidth={2.2} />
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </fieldset>
  );
});
