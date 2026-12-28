import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  beginComposerDraftSubmission,
  composerDraftBindingsKey,
  composerDraftStorageKey,
  flushComposerDrafts,
  composerDraftMarks,
  queueComposerDraft,
  setComposerFileThreads,
  subscribeComposerDraftMarks,
  readComposerDraft,
  readComposerDraftBindings,
  settleComposerDraftSubmission,
  writeComposerDraft,
} from "./composer-draft.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe("composer drafts", () => {
  it("scopes stored drafts per thread", () => {
    expect(composerDraftStorageKey("bot:1")).toBe("livingbot.composerDraft.bot:1");
    expect(composerDraftStorageKey("group:2")).toBe("livingbot.composerDraft.group:2");
  });

  it("round-trips a draft and clears the key when empty", () => {
    const storage = memoryStorage();
    expect(readComposerDraft("bot:1", storage)).toBe("");
    writeComposerDraft("bot:1", "hello @ada", storage);
    expect(readComposerDraft("bot:1", storage)).toBe("hello @ada");
    expect(readComposerDraft("group:2", storage)).toBe("");
    writeComposerDraft("bot:1", "", storage);
    expect(readComposerDraft("bot:1", storage)).toBe("");
  });

  it("tolerates missing storage", () => {
    expect(readComposerDraft("bot:1", null)).toBe("");
    expect(() => writeComposerDraft("bot:1", "hi", null)).not.toThrow();
  });
  it("keeps raw text and restores exact, versioned occurrence bindings", () => {
    const storage = memoryStorage();
    const bindings = [
      { start: 0, end: 4, mention: { kind: "bot" as const, id: "bot-bob", name: "Bob" } },
      { start: 9, end: 13, mention: { kind: "group" as const, id: "group-bob", name: "Bob" } },
    ];
    writeComposerDraft("thread", "@Bob and @Bob", storage, bindings);
    expect(storage.getItem(composerDraftStorageKey("thread"))).toBe("@Bob and @Bob");
    expect(readComposerDraftBindings("thread", storage)).toEqual(bindings);
    writeComposerDraft("thread", "@Bob and @Bob", storage);
    expect(readComposerDraftBindings("thread", storage)).toEqual(bindings);
    writeComposerDraft("thread", "new text", storage);
    expect(readComposerDraftBindings("thread", storage)).toEqual([]);
  });

  it("preserves legacy raw drafts and discards stale or unsupported metadata only", () => {
    const storage = memoryStorage({ [composerDraftStorageKey("thread")]: "@Bob" });
    expect(readComposerDraftBindings("thread", storage)).toEqual([]);
    for (const record of [
      { version: 1, text: "different", bindings: [] },
      { version: 2, text: "@Bob", bindings: [] },
    ]) {
      storage.setItem(composerDraftBindingsKey("thread"), JSON.stringify(record));
      expect(readComposerDraftBindings("thread", storage)).toEqual([]);
      expect(readComposerDraft("thread", storage)).toBe("@Bob");
      expect(storage.getItem(composerDraftBindingsKey("thread"))).toBeNull();
    }
    storage.setItem(composerDraftBindingsKey("thread"), "broken json");
    expect(readComposerDraftBindings("thread", storage)).toEqual([]);
    expect(readComposerDraft("thread", storage)).toBe("@Bob");
  });

  it("does not clear a newer same-text binding written by another tab when a send accepts", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      const group = [
        { start: 0, end: 4, mention: { kind: "group" as const, id: "group", name: "Bob" } },
      ];
      const bot = [{ start: 0, end: 4, mention: { kind: "bot" as const, id: "bot", name: "Bob" } }];
      writeComposerDraft("thread", "@Bob", storage, group);
      const submitted = beginComposerDraftSubmission("thread", "@Bob");
      storage.setItem(
        composerDraftBindingsKey("thread"),
        JSON.stringify({ version: 1, text: "@Bob", bindings: bot }),
      );
      settleComposerDraftSubmission("thread", submitted, true);
      expect(readComposerDraft("thread", storage)).toBe("@Bob");
      expect(readComposerDraftBindings("thread", storage)).toEqual(bot);
      const accepted = beginComposerDraftSubmission("thread", "@Bob");
      settleComposerDraftSubmission("thread", accepted, true);
      expect(readComposerDraft("thread", storage)).toBe("");
      expect(storage.getItem(composerDraftBindingsKey("thread"))).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("saving what is being typed", () => {
  beforeEach(() => {
    flushComposerDrafts();
  });

  it("writes a burst of keys once, keeping the last text", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.useFakeTimers();
    try {
      queueComposerDraft("thread", "h");
      queueComposerDraft("thread", "he");
      queueComposerDraft("thread", "hello");
      // Nothing has reached the device yet: the burst is still being typed.
      expect(readComposerDraft("thread", storage)).toBe("");
      vi.advanceTimersByTime(500);
      expect(readComposerDraft("thread", storage)).toBe("hello");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("writes at once when the page or the chat is about to change", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      queueComposerDraft("thread", "half a thought");
      flushComposerDrafts();
      expect(readComposerDraft("thread", storage)).toBe("half a thought");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("settles a send against keys that were still waiting to be saved", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      const submitted = beginComposerDraftSubmission("thread", "sent");
      queueComposerDraft("thread", "typed while it sent");
      settleComposerDraftSubmission("thread", submitted, true);
      // The newer text owned the draft, so accepting the message must not clear it.
      expect(readComposerDraft("thread", storage)).toBe("typed while it sent");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("draft marks for the sidebar", () => {
  it("marks the chats holding saved text and the chats holding files", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      let changes = 0;
      const stop = subscribeComposerDraftMarks(() => {
        changes += 1;
      });
      writeComposerDraft("bot:1", "unsent", storage);
      expect(composerDraftMarks().text.has("bot:1")).toBe(true);

      setComposerFileThreads(["group-9"]);
      expect(composerDraftMarks().files.has("group-9")).toBe(true);
      expect(changes).toBeGreaterThan(0);

      // Sending or clearing the draft takes the mark away again.
      writeComposerDraft("bot:1", "", storage);
      expect(composerDraftMarks().text.has("bot:1")).toBe(false);

      stop();
      setComposerFileThreads([]);
      expect(composerDraftMarks().files.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
