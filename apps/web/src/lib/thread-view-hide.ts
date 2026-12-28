/**
 * A per-device message floor that only affects what this browser paints. Nothing is deleted:
 * the server keeps every message, the bot's context and memory still include them, and another
 * device opening the same chat sees the full history.
 */
const STORAGE_PREFIX = "livingbot:thread-hidden-through:";

export function threadHiddenThroughStorageKey(
  userId: string | null | undefined,
  threadId: string | null | undefined,
): string | null {
  if (!userId || !threadId) return null;
  return `${STORAGE_PREFIX}${userId}:${threadId}`;
}

/** The highest seq this device has folded away, or null when the chat paints in full. */
export function readThreadHiddenThrough(
  userId: string | null | undefined,
  threadId: string | null | undefined,
): number | null {
  const storageKey = threadHiddenThroughStorageKey(userId, threadId);
  if (!storageKey) return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null) return null;
    const saved = Number(raw);
    return Number.isInteger(saved) && saved >= 0 ? saved : null;
  } catch {
    return null;
  }
}

export function writeThreadHiddenThrough(
  userId: string | null | undefined,
  threadId: string | null | undefined,
  throughSeq: number | null,
): void {
  const storageKey = threadHiddenThroughStorageKey(userId, threadId);
  if (!storageKey) return;
  try {
    if (throughSeq === null) window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, String(throughSeq));
  } catch {
    // Ignore quota / private-mode failures; the in-memory floor still applies.
  }
}

/** The newest seq a chat holds, which is what folding it away hides through. */
export function newestMessageSeq(messages: readonly { seq: number }[]): number | null {
  let newest: number | null = null;
  for (const message of messages) {
    if (newest === null || message.seq > newest) newest = message.seq;
  }
  return newest;
}

/** Nothing below the floor paints; a message that arrives now stays visible. */
export function messagesAboveFloor<T extends { seq: number }>(
  messages: readonly T[],
  hiddenThrough: number | null,
): readonly T[] {
  if (hiddenThrough === null) return messages;
  return messages.filter((message) => message.seq > hiddenThrough);
}

const HIDDEN_CHANGED_EVENT = "livingbot:thread-hidden-changed";

/** Tell the open chat that some other panel changed its hidden floor. */
export function notifyThreadHiddenChanged(threadId: string): void {
  try {
    window.dispatchEvent(new CustomEvent(HIDDEN_CHANGED_EVENT, { detail: { threadId } }));
  } catch {
    // no window (tests)
  }
}

export function subscribeThreadHiddenChanged(listener: (threadId: string) => void): () => void {
  const handler = (event: Event) => {
    const threadId = (event as CustomEvent<{ threadId?: string }>).detail?.threadId ?? "";
    listener(threadId);
  };
  window.addEventListener(HIDDEN_CHANGED_EVENT, handler);
  return () => window.removeEventListener(HIDDEN_CHANGED_EVENT, handler);
}
