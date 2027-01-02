import { useLingui } from "@lingui/react/macro";
import type {
  AgentSkillCatalogEntry,
  ContextSourceRef,
  QueuedMessage,
  ThreadMessage,
} from "@livingbot/contracts";
import { INLINE_VISUAL_REFERENCE_EVENT } from "@livingbot/contracts";
import type { ComposerMention, ComposerMentionRange } from "@livingbot/core";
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
  serializeComposerPrompt,
  updateComposerMentionBindings,
  validateComposerMentionBindings,
  wrapMentionHighlightIndex,
} from "@livingbot/core";
import { Button } from "@livingbot/ui-web";
import { ArrowUp, Box, Loader2, Paperclip, Plus, Square, X } from "lucide-react";
import type { ClipboardEvent, DragEvent, RefObject } from "react";
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DictationControls, useClickDictation } from "../../components/composer/DictationInput";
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
  isUnnamedMarker,
  withSniffedImageType,
} from "../../lib/pending-attachments";
import { CHAT_COLUMN_PADDING } from "../../lib/transcript-layout";
import { groupRoutinesByNextRun } from "../../lib/task-board";
import { ComposerReplyPreview } from "./chat-context";
import type { PendingAttachment } from "./chat-shared";
import { previewMessageText } from "./chat-shared";
import { ComposerError } from "./composer-error";
import {
  ComposerChip,
  ComposerMentionHighlights,
  MentionPicker,
  type MentionPickerCategory,
  type MentionPickerSubmenu,
  type MentionPickerSubmenuOption,
  type MentionPickerTopOption,
} from "./composer-mentions";
import { SlashPicker } from "./composer-slash-picker";
import { onInsertPrompt } from "../../lib/prompt-events";
import { nextComposerTip } from "./composer-tips";
import { isApplePlatform } from "./shell-shortcuts";
import { displayTitle, matchesQuery, SOURCE_KINDS } from "../warehouse/format";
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

const ATTACHMENT_ACCEPT = attachmentPickerAccept(navigator.userAgent);
const COMPOSER_TEXT = "rk-scroll whitespace-pre-wrap break-words px-0.5 py-0.5 text-body1";
const NO_QUEUED_MESSAGES: readonly QueueStripItem[] = [];
/** Skills the reader picked before float to the top of the `/` menu. */
const RECENT_SKILLS_KEY = "livingbot.slash.recentSkills";
const MAX_VISIBLE_SKILLS = 12;

function readRecentSkills(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_SKILLS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((name): name is string => typeof name === "string").slice(0, 8)
      : [];
  } catch {
    return [];
  }
}

function rememberSkill(name: string): string[] {
  const next = [name, ...readRecentSkills().filter((entry) => entry !== name)].slice(0, 8);
  try {
    window.localStorage.setItem(RECENT_SKILLS_KEY, JSON.stringify(next));
  } catch {
    // Private mode or full storage: ordering simply falls back to the catalog order.
  }
  return next;
}

export type ArtifactOption = {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  workspacePath?: string;
};

function mentionMeta(mention: ComposerMention): string | undefined {
  if (mention.kind === "bot" || mention.kind === "group") return undefined;
  return mention.subtitle;
}

function formatArtifactSize(bytes?: number): string | undefined {
  if (bytes === undefined) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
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
  listArtifacts,
  agentSkills,
  onSlashOpen,
  contextSourceTarget,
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
    contextSourceIds?: string[],
    contextSources?: ContextSourceRef[],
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
  /** Lists the Bot's outputs (产出) matching the @ query. */
  listArtifacts?: (query: string) => Promise<ArtifactOption[]>;
  agentSkills?: AgentSkillCatalogEntry[];
  onSlashOpen?: () => void;
  /** Private chat only: lets the composer pin 资料仓库 sources as the conversation's context. */
  contextSourceTarget?: ContextSourceTarget;
  draftKey: string;
  enterToSend: boolean;
  /** Messages waiting for the current turn to end, shown above the input. */
  queuedMessages?: readonly QueueStripItem[];
  /** A waiting message the pencil took back, to be placed in the composer. */
  restoredDraft?: {
    id: number;
    text: string;
    bindings: unknown[];
    contextSourceIds?: string[];
  } | null;
  onQueueSend?: (item: QueuedMessage) => void | Promise<void>;
  onQueueWithdraw?: (item: QueuedMessage) => void | Promise<void>;
  onQueueRemove?: (item: QueuedMessage) => void | Promise<void>;
  onQueueReorder?: (ids: string[]) => void | Promise<void>;
}) {
  const { t } = useLingui();
  // 输入框为空时显示的占位文案：每次切到另一个会话随机换一条用法小贴士。
  const apple = isApplePlatform();
  const composerTips = [
    t`按 ${apple ? "⌥⌘P" : "Ctrl+Alt+P"} 呼出提示词库`,
    t`输入 / 选择技能`,
    t`输入 @ 引用 Bot、文件或产出`,
    t`把文件拖进来，或直接粘贴截图`,
    t`按 ${apple ? "⌘K" : "Ctrl+K"} 打开命令菜单`,
    t`选中对话里的文字可以直接引用`,
    t`按 ${apple ? "⌘⇧M" : "Ctrl+Shift+M"} 开始语音听写`,
  ];
  const [tipIndex, setTipIndex] = useState(() => Math.floor(Math.random() * composerTips.length));
  useEffect(() => {
    setTipIndex((previous) => nextComposerTip(previous, composerTips.length));
    // 只在切换会话时换一条；composerTips 每次都新建，不进依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);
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
  const directSendRef = useRef(false);
  const [directSendTick, setDirectSendTick] = useState(0);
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
  /**
   * 提示词面板选中一条后，把正文放进草稿：有光标就插在光标处（没有 @ 提及绑定时），
   * 否则接在末尾。⌘⏎ 的直接发送在下一帧等草稿进了 state 再由下面的 effect 触发。
   */
  useEffect(() => {
    return onInsertPrompt(({ text, direct }) => {
      if (disabled || !text) return;
      const current = compositionRef.current;
      const field = textareaRef.current;
      const splice = Boolean(field) && current.bindings.length === 0;
      const start = splice ? (field!.selectionStart ?? current.text.length) : current.text.length;
      const end = splice ? (field!.selectionEnd ?? start) : current.text.length;
      const next = current.text.slice(0, start) + text + current.text.slice(end);
      const caret = start + text.length;
      pendingCaret.current = { start: caret, end: caret };
      commitComposition({ text: next, bindings: current.bindings });
      setSlashQuery(null);
      setMentionQuery(null);
      onDraftEdited?.();
      field?.focus();
      if (direct) {
        directSendRef.current = true;
        // 正文和现有草稿一模一样时 draft 不变，递一个计数让发送 effect 照样跑。
        setDirectSendTick((tick) => tick + 1);
      }
    });
  }, [disabled, onDraftEdited, draftKey]);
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
  /** The draft around the caret when dictation began; interim words replace only the middle. */
  const dictationBase = useRef<{
    prefix: string;
    suffix: string;
    bindings: typeof mentionBindings;
  } | null>(null);
  function applyDictation(text: string, commit = false) {
    if (!mountedRef.current || draftKeyRef.current !== draftKey) return;
    const base = dictationBase.current;
    if (!base) return;
    const start = base.prefix.length;
    const caret = start + text.length;
    const current = compositionRef.current.text;
    const liveEnd = Math.max(start, current.length - base.suffix.length);
    editSelections.current = [{ start, end: liveEnd }];
    if (commit) {
      // One undo step for the whole utterance, back to the text before dictation began.
      historyLog().record(
        { text: base.prefix + base.suffix, bindings: base.bindings, caret: start },
        "replace",
      );
      dictationBase.current = null;
    }
    pendingCaret.current = { start: caret, end: caret };
    updateDraft(base.prefix + text + base.suffix, caret, caret, { history: "skip" });
  }
  const [mentionQuery, setMentionQuery] = useState<string | null>(
    () =>
      composerMentionQuery(draft, draft.length, draft.length, mentionTargets, mentionBindings)
        ?.query ?? null,
  );
  const [mentionHighlightKey, setMentionHighlightKey] = useState<string | null>(null);
  const [mentionSubmenu, setMentionSubmenu] = useState<MentionPickerCategory | null>(null);
  const [artifactEntries, setArtifactEntries] = useState<ArtifactOption[]>([]);
  const [artifactListState, setArtifactListState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [artifactError, setArtifactError] = useState<string | null>(null);
  const artifactRequestId = useRef(0);
  const listArtifactsRef = useRef(listArtifacts);
  listArtifactsRef.current = listArtifacts;
  const [slashQuery, setSlashQuery] = useState<string | null>(() => {
    const slashMatch = /^\/([^\n]*)$/.exec(draft);
    return slashMatch ? (slashMatch[1] ?? "") : null;
  });
  const [slashHighlight, setSlashHighlight] = useState(0);
  const [recentSkills, setRecentSkills] = useState<string[]>(() => readRecentSkills());
  const slashPanelRef = useRef<HTMLDivElement>(null);
  const onCall = useCallSession() !== null;
  const talk = useClickDictation({
    transcribe: dictationTranscribe,
    disabled: disabled || onCall,
    sessionKey: draftKey,
    onStart: () => {
      const field = textareaRef.current;
      const text = compositionRef.current.text;
      const end = text.length;
      const start = Math.min(field?.selectionStart ?? end, end);
      const stop = Math.min(Math.max(start, field?.selectionEnd ?? end), end);
      dictationBase.current = {
        prefix: text.slice(0, start),
        suffix: text.slice(stop),
        bindings: compositionRef.current.bindings,
      };
    },
    onLive: (text) => applyDictation(text),
    onText: (text) => applyDictation(text, true),
  });
  const [selectedSkill, setSelectedSkill] = useState<AgentSkillCatalogEntry | null>(null);
  const contextSources = useComposerContextSources(contextSourceTarget);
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
    if (restoredDraft.contextSourceIds?.length) contextSources.restore(restoredDraft.contextSourceIds);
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
  }, [contextSources, draftKey, restoredDraft, textareaRef]);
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
      const active = document.activeElement;
      const typingElsewhere =
        active instanceof HTMLElement &&
        !composerBarRef.current?.contains(active) &&
        (active.isContentEditable ||
          active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT");
      if (!talk.recording && typingElsewhere) return;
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
  const slashListboxId = useId();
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
    draft.trim().length > 0 ||
    selectedSkill !== null ||
    pendingAttachments.length > 0 ||
    contextSources.selectedIds.length > 0;
  /** 提示词面板里按 ⌘⏎ 选了「直接发送」：等草稿落进 state 后替用户按下发送。 */
  useEffect(() => {
    if (!directSendRef.current) return;
    if (disabled || sending) return;
    directSendRef.current = false;
    if (canSend) void send();
  }, [canSend, disabled, sending, draft, directSendTick]);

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
    setMentionSubmenu(null);
    setArtifactEntries([]);
    setArtifactListState("idle");
    setArtifactError(null);
    artifactRequestId.current += 1;
    setSlashQuery(null);
    setSelectedSkill(null);
    retryNonce.current = null;
    editRevision.current += 1;
    pendingCaret.current = null;
    completedSelection.current = null;
    dictationBase.current = null;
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
      // file. The picture speaks for all of it, so only pictures are offered then. A real
      // named file beside a picture (a docx copied with its screenshot) is kept as well.
      const pictures = pasted.filter(isPictureFile);
      const onlyMarkersBeside = pasted
        .filter((file) => !isPictureFile(file))
        .every(isUnnamedMarker);
      const picked = pictures.length && onlyMarkersBeside ? pictures : pasted;
      return { accepted: pickFiles(picked), pictures };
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

  function insertMention(mention: ComposerMention): boolean {
    const field = textareaRef.current;
    if (!field) return false;
    const query = composerMentionQuery(
      draft,
      field.selectionStart,
      field.selectionEnd,
      knownMentions,
      mentionBindings,
    );
    if (!query || query.query !== mentionQuery) return false;
    markEdited();
    const completion = bindComposerMention(draft, query, mention, mentionBindings);
    commitComposition({ text: completion.text, bindings: completion.bindings });
    setMentionQuery(null);
    setMentionHighlightKey(null);
    setMentionSubmenu(null);
    // Restore after React has committed the new controlled value.
    pendingCaret.current = { start: completion.caret, end: completion.caret };
    return true;
  }

  function insertSkill(skill: AgentSkillCatalogEntry) {
    markEdited();
    setSelectedSkill(skill);
    setRecentSkills(rememberSkill(skill.name));
    commitComposition({ text: "", bindings: [] });
    setSlashQuery(null);
  }

  /** Esc abandons the whole `/query`, not just the panel, so nothing left over needs deleting. */
  function clearSlashDraft() {
    markEdited();
    commitComposition({ text: "", bindings: [] }, false);
    setSlashQuery(null);
    setSlashHighlight(0);
  }

  function removeSkill() {
    markEdited();
    setSelectedSkill(null);
  }

  const mentionQueryValue = mentionQuery?.trim().toLowerCase() ?? "";
  const matchedTargets = useMemo(() => {
    if (mentionQuery === null) return [];
    const query = mentionQuery.trim().toLowerCase();
    return (mentionTargets ?? []).filter((target) => {
      if (!query) return true;
      if (target.name.toLowerCase().startsWith(query)) return true;
      return target.kind === "routine" && (target.subtitle ?? "").toLowerCase().includes(query);
    });
  }, [mentionQuery, mentionTargets]);
  const routineTargets = useMemo(
    () => matchedTargets.filter((target) => target.kind === "routine"),
    [matchedTargets],
  );
  const connectorTargets = useMemo(
    () => matchedTargets.filter((target) => target.kind === "connector"),
    [matchedTargets],
  );
  /**
   * Routines read like the task panel's timeline: day sections ordered by next run, then
   * on-demand routines and switched-off ones at the bottom.
   */
  const routineRows = useMemo(() => {
    const ordered = groupRoutinesByNextRun(
      routineTargets.map((mention) => ({
        mention,
        enabled: mention.active !== false,
        nextRunAt: mention.nextRunAt ? Date.parse(mention.nextRunAt) || null : null,
        botName: mention.botName ?? "",
        name: mention.name,
      })),
    );
    const rows: Array<{ mention: ComposerMention; section: string }> = [];
    for (const group of ordered.scheduled) {
      for (const entry of group.entries) rows.push({ mention: entry.mention, section: group.label });
    }
    const paused = ordered.unscheduled.filter((entry) => !entry.enabled);
    const onDemand = ordered.unscheduled.filter((entry) => entry.enabled);
    for (const entry of onDemand) {
      rows.push({ mention: entry.mention, section: t`Not on a schedule` });
    }
    for (const entry of paused) rows.push({ mention: entry.mention, section: t`Switched off` });
    return rows;
  }, [routineTargets, t]);
  const flatTargets = useMemo(
    () =>
      matchedTargets.filter(
        (target) =>
          target.kind !== "routine" &&
          target.kind !== "connector" &&
          target.kind !== "file" &&
          target.kind !== "artifact" &&
          target.kind !== "source",
      ),
    [matchedTargets],
  );
  const sourceMatches = useMemo(() => {
    if (!contextSources.enabled || mentionQuery === null) return [];
    const query = mentionQuery.trim();
    return contextSources.sources.filter((source) => !query || matchesQuery(source, query));
  }, [contextSources.enabled, contextSources.sources, mentionQuery]);

  const topOptions = useMemo<MentionPickerTopOption[]>(() => {
    if (mentionQuery === null) return [];
    const options: MentionPickerTopOption[] = flatTargets.map((mention) => ({
      type: "mention",
      key: mentionChipKey(mention),
      label: mention.name,
      meta: mentionMeta(mention),
      mention,
    }));
    if (routineTargets.length > 0) {
      options.push({
        type: "category",
        key: "category:routines",
        label: t`Routines`,
        meta: String(routineTargets.length),
        category: "routines",
      });
    }
    if (connectorTargets.length > 0) {
      options.push({
        type: "category",
        key: "category:connectors",
        label: t`Connectors`,
        meta: String(connectorTargets.length),
        category: "connectors",
      });
    }
    if (listArtifacts) {
      options.push({
        type: "category",
        key: "category:artifacts",
        label: t`Outputs`,
        category: "artifacts",
      });
    }
    if (sourceMatches.length > 0) {
      options.push({
        type: "category",
        key: "category:sources",
        label: t`Warehouse sources`,
        meta: String(sourceMatches.length),
        category: "sources",
      });
    }
    return options;
  }, [
    connectorTargets.length,
    flatTargets,
    listArtifacts,
    mentionQuery,
    routineTargets.length,
    sourceMatches.length,
    t,
  ]);

  const rawTopIndex = topOptions.findIndex((option) => option.key === mentionHighlightKey);
  const parentCategoryIndex = mentionSubmenu
    ? topOptions.findIndex(
        (option) => option.type === "category" && option.category === mentionSubmenu,
      )
    : -1;
  const activeTopIndex = clampMentionHighlightIndex(
    rawTopIndex >= 0 ? rawTopIndex : parentCategoryIndex,
    topOptions.length,
  );
  const mentionPickerOpen = mentionQuery !== null && topOptions.length > 0;
  const submenuView = useMemo<MentionPickerSubmenu | null>(() => {
    if (!mentionPickerOpen || !mentionSubmenu) return null;
    if (mentionSubmenu === "routines") {
      return {
        category: "routines",
        label: t`Routines`,
        options: routineRows.map(({ mention, section }) => ({
          type: "mention",
          key: mentionChipKey(mention),
          label: mention.name,
          meta: mentionMeta(mention),
          mention,
          section,
        })),
        empty: t`No routines`,
      };
    }
    if (mentionSubmenu === "connectors") {
      return {
        category: "connectors",
        label: t`Connectors`,
        options: connectorTargets.map((mention) => ({
          type: "mention",
          key: mentionChipKey(mention),
          label: mention.name,
          meta: mentionMeta(mention),
          mention,
        })),
        empty: t`No connectors`,
      };
    }
    if (mentionSubmenu === "artifacts") {
      if (!listArtifacts) return null;
      return {
        category: "artifacts",
        label: t`Outputs`,
        options: artifactEntries.map((artifact) => ({
          type: "mention" as const,
          key: mentionChipKey({ kind: "artifact", id: artifact.id }),
          label: artifact.name,
          meta: formatArtifactSize(artifact.size),
          mention: {
            kind: "artifact" as const,
            id: artifact.id,
            name: artifact.name,
            mimeType: artifact.mimeType,
            ...(artifact.workspacePath ? { workspacePath: artifact.workspacePath } : {}),
          },
        })),
        loading: artifactListState === "loading" || artifactListState === "idle",
        error:
          artifactListState === "error" ? (artifactError ?? t`Couldn't load outputs`) : null,
        empty: mentionQueryValue ? t`No matching outputs` : t`No outputs yet`,
      };
    }
    return {
      category: "sources",
      label: t`Warehouse sources`,
      options: sourceMatches.map((source) => {
        const title = displayTitle(source);
        const kindLabel = SOURCE_KINDS[source.kind].label;
        return {
          type: "mention" as const,
          key: mentionChipKey({ kind: "source", id: source.id }),
          label: title,
          meta: kindLabel,
          mention: {
            kind: "source" as const,
            id: source.id,
            name: title,
            subtitle: kindLabel,
            sourceKind: source.kind,
          },
        };
      }),
      empty: t`No matching sources`,
    };
  }, [
    artifactEntries,
    artifactError,
    artifactListState,
    connectorTargets,
    listArtifacts,
    mentionPickerOpen,
    mentionQueryValue,
    mentionSubmenu,
    routineRows,
    sourceMatches,
    t,
  ]);
  const activeSubOptionIndex =
    submenuView?.options.findIndex((option) => option.key === mentionHighlightKey) ?? -1;
  const activeMentionOptionId = mentionPickerOpen
    ? mentionSubmenu && activeSubOptionIndex >= 0
      ? `${mentionListboxId}-sub-${activeSubOptionIndex}`
      : `${mentionListboxId}-option-${activeTopIndex}`
    : undefined;

  useEffect(() => {
    setMentionHighlightKey(null);
    setMentionSubmenu(null);
    setArtifactEntries([]);
    setArtifactListState("idle");
    setArtifactError(null);
    artifactRequestId.current += 1;
  }, [mentionQuery]);

  useEffect(() => {
    if (mentionSubmenu !== "artifacts") return;
    const loader = listArtifactsRef.current;
    if (!loader) return;
    const requestId = ++artifactRequestId.current;
    setArtifactListState("loading");
    setArtifactError(null);
    loader(mentionQueryValue)
      .then((entries) => {
        if (artifactRequestId.current !== requestId) return;
        setArtifactEntries(entries);
        setArtifactListState("ready");
      })
      .catch((cause: unknown) => {
        if (artifactRequestId.current !== requestId) return;
        setArtifactEntries([]);
        setArtifactListState("error");
        setArtifactError(cause instanceof Error ? cause.message : String(cause));
      });
  }, [mentionQueryValue, mentionSubmenu]);

  function openMentionSubmenu(category: MentionPickerCategory) {
    if (mentionSubmenu !== category) {
      setMentionSubmenu(category);
      if (category === "artifacts") {
        setArtifactEntries([]);
        setArtifactListState("idle");
        setArtifactError(null);
        artifactRequestId.current += 1;
      }
    }
    setMentionHighlightKey(`category:${category}`);
  }

  /** Drops the `@query` that opened the picker without leaving a mention token in the draft. */
  function clearMentionTrigger() {
    const field = textareaRef.current;
    const query = field
      ? composerMentionQuery(
          draft,
          field.selectionStart,
          field.selectionEnd,
          knownMentions,
          mentionBindings,
        )
      : null;
    if (!query || query.query !== mentionQuery) return;
    const next = `${draft.slice(0, query.start)}${draft.slice(query.end)}`;
    updateDraft(next, query.start, query.start);
    pendingCaret.current = { start: query.start, end: query.start };
    setMentionQuery(null);
    setMentionHighlightKey(null);
    setMentionSubmenu(null);
  }

  function selectMentionPickerOption(
    option: MentionPickerTopOption | MentionPickerSubmenuOption,
  ) {
    if (option.type === "category") {
      openMentionSubmenu(option.category);
      return;
    }
    const mention = option.mention;
    if (mention.kind === "source") {
      // A warehouse source is a context chip on the message, not inline text: pinning it
      // should not also leave "@Title" behind in the sentence.
      const source = contextSources.sources.find((entry) => entry.id === mention.id);
      if (!source) return;
      clearMentionTrigger();
      contextSources.selectSource(source);
      return;
    }
    insertMention(mention);
  }

  function hoverMentionPickerOption(
    option: MentionPickerTopOption | MentionPickerSubmenuOption,
    region: "top" | "sub",
  ) {
    setMentionHighlightKey(option.key);
    if (region !== "top") return;
    if (option.type === "category") openMentionSubmenu(option.category);
    else if (option.type === "mention" && mentionSubmenu !== null) setMentionSubmenu(null);
  }

  const slashMenu = useMemo<{ skills: AgentSkillCatalogEntry[]; hiddenCount: number }>(() => {
    if (slashQuery === null) return { skills: [], hiddenCount: 0 };
    const query = slashQuery.trim().toLowerCase();
    const rank = new Map(recentSkills.map((name, index) => [name, index]));
    const matchedSkills = (agentSkills ?? [])
      .filter((skill) => {
        if (!query) return true;
        return (
          skill.name.toLowerCase().includes(query) ||
          skill.description.toLowerCase().includes(query)
        );
      })
      // Stable sort: skills picked before float up, everything else keeps the catalog order.
      .sort(
        (left, right) =>
          (rank.get(left.name) ?? Number.MAX_SAFE_INTEGER) -
          (rank.get(right.name) ?? Number.MAX_SAFE_INTEGER),
      );
    const visibleSkills = matchedSkills.slice(0, MAX_VISIBLE_SKILLS);
    return {
      skills: visibleSkills,
      hiddenCount: matchedSkills.length - visibleSkills.length,
    };
  }, [agentSkills, recentSkills, slashQuery]);

  const showSlashPicker =
    slashQuery !== null && mentionQuery === null && selectedSkill === null;
  const activeSlashIndex = Math.min(
    slashHighlight,
    Math.max(slashMenu.skills.length - 1, 0),
  );

  useEffect(() => {
    setSlashHighlight(0);
  }, [slashQuery]);

  // Clicking anywhere outside the composer abandons the menu instead of leaving it stranded.
  useEffect(() => {
    if (!showSlashPicker) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && composerBarRef.current?.contains(target)) return;
      setSlashQuery(null);
    };
    window.addEventListener("pointerdown", closeOutside, true);
    return () => window.removeEventListener("pointerdown", closeOutside, true);
  }, [showSlashPicker]);

  async function send(imageHandling?: "file") {
    if (!canSend || sending || disabled) return;
    const revision = editRevision.current;
    const clientNonce = retryNonce.current ?? newClientId();
    retryNonce.current = null;
    const submitted = compositionRef.current;
    const text = serializeComposerPrompt(submitted.text, selectedSkill);
    const mentions = composerMentionsForPrompt(submitted.text, selectedSkill, submitted.bindings);
    // Picks belong to this one message: they ride along with the send and leave the composer.
    const contextSourceIds = [...contextSources.selectedIds];
    const contextSourceRefs = contextSources.selectedSources.map((source) => ({
      id: source.id,
      title: displayTitle(source),
      kind: source.kind,
    }));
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
    if (contextSourceIds.length) contextSources.clear();
    try {
      const draftArg = {
        text: submitted.text,
        bindings: submitted.bindings,
      };
      const accepted =
        (await (contextSourceIds.length
          ? onSend(
              text,
              mentions,
              clientNonce,
              imageHandling,
              draftArg,
              contextSourceIds,
              contextSourceRefs,
            )
          : onSend(text, mentions, clientNonce, imageHandling, draftArg))) !== false;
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
    if (contextSourceIds.length) contextSources.restore(contextSourceIds);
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
        <MentionPicker
          id={mentionListboxId}
          options={topOptions}
          activeKey={mentionHighlightKey}
          submenu={submenuView}
          onHover={hoverMentionPickerOption}
          onSelect={selectMentionPickerOption}
        />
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
        {showSlashPicker ? (
          <SlashPicker
            id={slashListboxId}
            skills={slashMenu.skills}
            activeIndex={activeSlashIndex}
            hiddenCount={slashMenu.hiddenCount}
            panelRef={slashPanelRef}
            onHover={setSlashHighlight}
            onSelect={insertSkill}
          />
        ) : null}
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
        {contextSources.selectedSources.length || selectedSkill ? (
          <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1.5">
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
          </div>
        ) : null}
        {talk.recording !== null ? (
          <span className="sr-only" role="status">
            {t`Listening…`}
          </span>
        ) : null}
        <div
          ref={composerFieldRef}
          data-testid="composer-field"
          className="flex min-w-0 items-end gap-1.5 px-1.5"
        >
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
                const composing = event.nativeEvent.isComposing || event.keyCode === 229;
                if (showSlashPicker && !composing) {
                  const count = slashMenu.skills.length;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    if (count > 0) {
                      setSlashHighlight(
                        wrapMentionHighlightIndex(
                          activeSlashIndex + (event.key === "ArrowDown" ? 1 : -1),
                          count,
                        ),
                      );
                    }
                    return;
                  }
                  if (
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.altKey &&
                    (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))
                  ) {
                    // Enter confirms the highlighted row instead of sending "/query" as a message.
                    event.preventDefault();
                    const skill = slashMenu.skills[activeSlashIndex];
                    if (skill) insertSkill(skill);
                    return;
                  }
                }
                if (mentionPickerOpen && mentionSubmenu && submenuView) {
                  const options = submenuView.options;
                  const count = options.length;
                  if (!composing) {
                    if (count > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                      event.preventDefault();
                      const raw = options.findIndex(
                        (option) => option.key === mentionHighlightKey,
                      );
                      const current = raw >= 0 ? raw : 0;
                      const next =
                        event.key === "ArrowDown"
                          ? wrapMentionHighlightIndex(current + 1, count)
                          : raw >= 0
                            ? wrapMentionHighlightIndex(current - 1, count)
                            : count - 1;
                      setMentionHighlightKey(options[next]!.key);
                      return;
                    }
                    if (
                      count > 0 &&
                      ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab")
                    ) {
                      event.preventDefault();
                      const raw = options.findIndex(
                        (option) => option.key === mentionHighlightKey,
                      );
                      const target = options[raw >= 0 ? raw : 0];
                      if (target) selectMentionPickerOption(target);
                      return;
                    }
                    if (event.key === "ArrowLeft" || event.key === "Escape") {
                      event.preventDefault();
                      const parentKey = `category:${mentionSubmenu}`;
                      setMentionSubmenu(null);
                      setMentionHighlightKey(parentKey);
                      return;
                    }
                  }
                } else {
                  const action = resolveMentionPickerKey({
                    key: event.key,
                    shiftKey: event.shiftKey,
                    ctrlKey: event.ctrlKey,
                    metaKey: event.metaKey,
                    enterToSend,
                    isComposing: composing,
                    optionCount: mentionPickerOpen ? topOptions.length : 0,
                    highlightedIndex: activeTopIndex,
                  });
                  if (action.type === "complete") {
                    const option = topOptions[action.index];
                    if (!option) return;
                    event.preventDefault();
                    if (option.type === "category") openMentionSubmenu(option.category);
                    else insertMention(option.mention);
                    return;
                  }
                  if (action.type === "move") {
                    const option = topOptions[action.index];
                    if (!option) return;
                    event.preventDefault();
                    setMentionHighlightKey(option.key);
                    return;
                  }
                  if (action.type === "dismiss") {
                    event.preventDefault();
                    completedSelection.current = event.currentTarget.selectionStart;
                    setMentionQuery(null);
                    setMentionHighlightKey(null);
                    setMentionSubmenu(null);
                    return;
                  }
                  if (action.type === "send") {
                    event.preventDefault();
                    void send();
                    return;
                  }
                  if (event.key === "ArrowRight" && mentionPickerOpen) {
                    const option = topOptions[activeTopIndex];
                    if (option?.type === "category") {
                      event.preventDefault();
                      openMentionSubmenu(option.category);
                      return;
                    }
                  }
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
                  clearSlashDraft();
                  return;
                }
                if (running && !sending) {
                  event.preventDefault();
                  void onStop();
                }
              }}
              disabled={disabled}
              placeholder={
                showComposerPlaceholder ? (composerTips[tipIndex] ?? composerTips[0]) : undefined
              }
              aria-label={targetLabel ?? (activeName ? t`Message ${activeName}` : t`Message`)}
              role="combobox"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded={mentionPickerOpen || showSlashPicker}
              aria-controls={
                mentionPickerOpen
                  ? mentionListboxId
                  : showSlashPicker
                    ? slashListboxId
                    : undefined
              }
              aria-activedescendant={
                mentionPickerOpen
                  ? activeMentionOptionId
                  : showSlashPicker
                    ? `${slashListboxId}-option-${activeSlashIndex}`
                    : undefined
              }
              name="chat-message"
              autoComplete="off"
              dir="auto"
              rows={1}
              inert={talk.recording !== null}
              className={`${COMPOSER_TEXT} block max-h-40 min-h-[52px] w-full resize-none overflow-y-auto bg-transparent text-transparent caret-foreground outline-none placeholder:text-muted-foreground selection:bg-ring/30 selection:text-transparent disabled:opacity-40 forced-colors:text-[CanvasText]`}
            />
            <ComposerMentionHighlights
              ref={mirrorRef}
              text={draft}
              bindings={mentionBindings}
              targets={mentionTargets ?? []}
              className={`${COMPOSER_TEXT} pointer-events-none absolute inset-0 overflow-y-hidden text-foreground [unicode-bidi:plaintext] forced-colors:hidden ${disabled ? "opacity-40" : ""}`}
            />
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
                    title={t`Stop this turn, including any Bot handoff in progress`}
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
