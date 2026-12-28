import type { ComposerMentionBinding } from "@livingbot/core";
import { validateComposerMentionBindings } from "@livingbot/core";
import { useSyncExternalStore } from "react";

export const COMPOSER_DRAFT_STORAGE_PREFIX = "livingbot.composerDraft.";
const COMPOSER_BINDINGS_STORAGE_PREFIX = "livingbot.composerBindings.";

type ComposerDraftSubmission = { text: string; bindingRecord: string | null };
const pendingSubmissions = new Map<string, ComposerDraftSubmission>();
const acceptedListeners = new Map<string, Set<(text: string) => void>>();

export function beginComposerDraftSubmission(
  threadKey: string,
  text: string,
): ComposerDraftSubmission {
  writeComposerDraft(threadKey, text);
  const submission = { text, bindingRecord: readBindingRecord(threadKey) };
  pendingSubmissions.set(threadKey, submission);
  return submission;
}

export function settleComposerDraftSubmission(
  threadKey: string,
  submission: ComposerDraftSubmission,
  accepted: boolean,
): void {
  // Keys typed while the send was in flight are still queued; they must reach storage before
  // this decides whether the submission still owns the draft.
  flushQueuedDrafts();
  if (pendingSubmissions.get(threadKey) !== submission) return;
  pendingSubmissions.delete(threadKey);
  if (
    !accepted ||
    readComposerDraft(threadKey) !== submission.text ||
    readBindingRecord(threadKey) !== submission.bindingRecord
  )
    return;
  writeComposerDraft(threadKey, "");
  for (const listener of acceptedListeners.get(threadKey) ?? []) listener(submission.text);
}

let unsavedWork = false;

/**
 * The shell reports work a reload would lose: a send (typed or spoken) until the server answers,
 * or picked attachments, which live only in memory.
 */
export function setComposerUnsavedWork(pending: boolean): void {
  unsavedWork = pending;
}

/** A send waiting for its answer, or attachments that only exist in memory. */
export function composerHoldsUnsavedWork(): boolean {
  return pendingSubmissions.size > 0 || unsavedWork;
}

/** Unsaved composer work, or saved text in any composer that has not been sent. */
export function hasUnsentComposerDraft(storage: Storage | null = null): boolean {
  if (composerHoldsUnsavedWork()) return true;
  try {
    const drafts = storage ?? localStorage;
    for (let index = 0; index < drafts.length; index++) {
      const key = drafts.key(index);
      if (key?.startsWith(COMPOSER_DRAFT_STORAGE_PREFIX) && drafts.getItem(key)) return true;
    }
  } catch {
    // Without storage the draft lives only in memory, so treat it as unsent.
    return true;
  }
  return false;
}

/** Signing out leaves no saved draft, or its mentions, for whoever uses this browser next. */
export function clearComposerDrafts(): void {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
    for (const key of keys) {
      if (
        key?.startsWith(COMPOSER_DRAFT_STORAGE_PREFIX) ||
        key?.startsWith(COMPOSER_BINDINGS_STORAGE_PREFIX)
      )
        localStorage.removeItem(key);
    }
  } catch {
    // Without storage no draft was saved.
  }
  publishDraftMarks();
}

export function subscribeComposerDraftAccepted(
  threadKey: string,
  listener: (text: string) => void,
): () => void {
  let listeners = acceptedListeners.get(threadKey);
  if (!listeners) {
    listeners = new Set();
    acceptedListeners.set(threadKey, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) acceptedListeners.delete(threadKey);
  };
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function getLocalStorage(): DraftStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function composerDraftStorageKey(threadKey: string): string {
  return `${COMPOSER_DRAFT_STORAGE_PREFIX}${threadKey}`;
}

export function composerDraftBindingsKey(threadKey: string): string {
  return `${COMPOSER_BINDINGS_STORAGE_PREFIX}${threadKey}`;
}

function readBindingRecord(threadKey: string, storage = getLocalStorage()): string | null {
  try {
    return storage?.getItem(composerDraftBindingsKey(threadKey)) ?? null;
  } catch {
    return null;
  }
}

/** Bindings are optional metadata; a stale record must never replace the raw text. */
export function readComposerDraftBindings(
  threadKey: string,
  storage: DraftStorage | null = getLocalStorage(),
): ComposerMentionBinding[] {
  if (!storage || !threadKey) return [];
  const key = composerDraftBindingsKey(threadKey);
  try {
    const raw = readBindingRecord(threadKey, storage);
    if (!raw) return [];
    const record = JSON.parse(raw);
    const text = readComposerDraft(threadKey, storage);
    if (record?.version !== 1 || record.text !== text) {
      storage.removeItem(key);
      return [];
    }
    return validateComposerMentionBindings(text, record.bindings);
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      /* The in-memory draft remains usable. */
    }
    return [];
  }
}

export function readComposerDraft(
  threadKey: string,
  storage: DraftStorage | null = getLocalStorage(),
): string {
  if (!storage || !threadKey) return "";
  try {
    return storage.getItem(composerDraftStorageKey(threadKey)) ?? "";
  } catch {
    return "";
  }
}

export function writeComposerDraft(
  threadKey: string,
  draft: string,
  storage: DraftStorage | null = getLocalStorage(),
  bindings?: readonly ComposerMentionBinding[],
): void {
  pendingSubmissions.delete(threadKey);
  if (!storage || !threadKey) return;
  try {
    // Plain-text callers preserve bindings only when they are resubmitting the
    // unchanged draft. New text without bindings cannot inherit old identities.
    if (bindings !== undefined || draft !== readComposerDraft(threadKey, storage) || !draft) {
      storage.removeItem(composerDraftBindingsKey(threadKey));
    }
    if (draft.length === 0) storage.removeItem(composerDraftStorageKey(threadKey));
    else storage.setItem(composerDraftStorageKey(threadKey), draft);
    if (bindings?.length && draft) {
      storage.setItem(
        composerDraftBindingsKey(threadKey),
        JSON.stringify({ version: 1, text: draft, bindings }),
      );
    }
  } catch {
    // Quota or private-mode failures: the draft still lives in memory.
  }
  publishDraftMarks();
}

/** Typing writes the draft at most this often; the last edit is what reaches the device. */
const DRAFT_SAVE_INTERVAL_MS = 500;

type QueuedDraft = { text: string; bindings?: readonly ComposerMentionBinding[] };
const queuedDrafts = new Map<string, QueuedDraft>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function flushQueuedDrafts(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const queued = [...queuedDrafts];
  queuedDrafts.clear();
  for (const [threadKey, draft] of queued) {
    writeComposerDraft(threadKey, draft.text, undefined, draft.bindings);
  }
}

/** Keeps what is being typed, without touching storage on every key. */
export function queueComposerDraft(
  threadKey: string,
  draft: string,
  bindings?: readonly ComposerMentionBinding[],
): void {
  if (!threadKey) return;
  queuedDrafts.set(threadKey, { text: draft, bindings });
  saveTimer ??= setTimeout(flushQueuedDrafts, DRAFT_SAVE_INTERVAL_MS);
}

/**
 * Writes anything still waiting right now: before switching chats, before a send takes the
 * draft over, and when the page goes away.
 */
export function flushComposerDrafts(): void {
  flushQueuedDrafts();
}

/** Which chats the sidebar marks: text saved on this device, and files still waiting to send. */
export type ComposerDraftMarks = {
  /** Draft keys, `bot:<id>` or `group:<id>`. */
  readonly text: ReadonlySet<string>;
  /** The chat id holding files, which the sidebar row also knows. */
  readonly files: ReadonlySet<string>;
};

let marks: ComposerDraftMarks = { text: new Set(), files: new Set() };
let marksLoaded = false;
const markListeners = new Set<() => void>();

function readDraftTextKeys(): ReadonlySet<string> {
  const keys = new Set<string>();
  try {
    const drafts = localStorage;
    for (let index = 0; index < drafts.length; index++) {
      const key = drafts.key(index);
      if (!key?.startsWith(COMPOSER_DRAFT_STORAGE_PREFIX)) continue;
      if (drafts.getItem(key)) keys.add(key.slice(COMPOSER_DRAFT_STORAGE_PREFIX.length));
    }
  } catch {
    // Without storage nothing was saved, so nothing is marked.
  }
  return keys;
}

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

function notifyMarks(next: ComposerDraftMarks): void {
  if (sameKeys(next.text, marks.text) && sameKeys(next.files, marks.files)) return;
  marks = next;
  for (const listener of markListeners) listener();
}

function publishDraftMarks(): void {
  const text = readDraftTextKeys();
  marksLoaded = true;
  notifyMarks({ text, files: marks.files });
}

/** The chats holding files that a reload would lose; kept in step by the composer's state. */
export function setComposerFileThreads(threadKeys: readonly string[]): void {
  const files = new Set(threadKeys);
  if (!marksLoaded) {
    marksLoaded = true;
    notifyMarks({ text: readDraftTextKeys(), files });
    return;
  }
  notifyMarks({ text: marks.text, files });
}

export function composerDraftMarks(): ComposerDraftMarks {
  if (!marksLoaded) {
    marksLoaded = true;
    marks = { text: readDraftTextKeys(), files: marks.files };
  }
  return marks;
}

export function subscribeComposerDraftMarks(listener: () => void): () => void {
  markListeners.add(listener);
  return () => {
    markListeners.delete(listener);
  };
}

export function useComposerDraftMarks(): ComposerDraftMarks {
  return useSyncExternalStore(subscribeComposerDraftMarks, composerDraftMarks, composerDraftMarks);
}
