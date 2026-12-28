/** A file waiting in a chat's composer, kept so reloading the page does not drop it. */
export interface StoredComposerAttachment {
  id: string;
  name: string;
  mimeType: string;
  /** Read when the picture was picked, so its bubble is right on the first frame. */
  width?: number;
  height?: number;
  file: File;
}

interface StoredThreadAttachments {
  savedAt: number;
  attachments: StoredComposerAttachment[];
}

const DB_NAME = "livingbot-composer-attachments";
const STORE = "threads";
let database: Promise<IDBDatabase | null> | undefined;

/**
 * What a chat's waiting files look like right now. The stored copy is rewritten only when this
 * changes — clicking around the composer must not push the same picture back to disk.
 */
export function attachmentSignature(
  attachments: readonly { id: string; width?: number; height?: number }[],
): string {
  return attachments
    .map(({ id, width, height }) => `${id}:${width ?? ""}x${height ?? ""}`)
    .join("|");
}

function db(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  database ??= new Promise<IDBDatabase | null>((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, 1);
    } catch {
      database = undefined;
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      database = undefined;
      resolve(null);
    };
    request.onblocked = () => resolve(null);
  });
  return database;
}

/** Runs one operation and answers null when the device cannot keep files at all. */
function run<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  return db().then(
    (handle) =>
      new Promise<T | null>((resolve) => {
        if (!handle) return resolve(null);
        try {
          const request = operation(handle.transaction(STORE, mode).objectStore(STORE));
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

/**
 * Every chat that still holds unsent files, the most recently touched first. A browser without
 * a database simply returns none.
 */
export async function readStoredAttachments(): Promise<Map<string, StoredComposerAttachment[]>> {
  const stored = new Map<string, StoredComposerAttachment[]>();
  const handle = await db();
  if (!handle) return stored;
  await new Promise<void>((resolve) => {
    try {
      const transaction = handle.transaction(STORE, "readonly");
      const store = transaction.objectStore(STORE);
      const keys = store.getAllKeys();
      const values = store.getAll();
      transaction.oncomplete = () => {
        const bags = (values.result ?? []) as StoredThreadAttachments[];
        const found = (keys.result ?? []).flatMap((key, index) => {
          const bag = bags[index];
          return typeof key === "string" && bag?.attachments?.length
            ? [{ key, savedAt: bag.savedAt ?? 0, attachments: bag.attachments }]
            : [];
        });
        for (const entry of found.sort((a, b) => b.savedAt - a.savedAt)) {
          stored.set(entry.key, entry.attachments);
        }
        resolve();
      };
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  return stored;
}

export async function writeStoredAttachments(
  threadKey: string,
  attachments: readonly StoredComposerAttachment[],
): Promise<void> {
  const bag: StoredThreadAttachments = { savedAt: Date.now(), attachments: [...attachments] };
  await run("readwrite", (store) => store.put(bag, threadKey));
}

export async function forgetStoredAttachments(threadKey: string): Promise<void> {
  await run("readwrite", (store) => store.delete(threadKey));
}

/** Signing out leaves no pasted file on this device. */
export async function clearStoredAttachments(): Promise<void> {
  await run("readwrite", (store) => store.clear());
}
