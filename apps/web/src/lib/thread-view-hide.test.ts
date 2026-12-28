import { describe, expect, it, vi } from "vitest";
import {
  messagesAboveFloor,
  newestMessageSeq,
  readThreadHiddenThrough,
  threadHiddenThroughStorageKey,
  writeThreadHiddenThrough,
} from "./thread-view-hide";

function stubStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  });
  return store;
}

describe("thread view hide floor", () => {
  it("keys the floor by user and thread, so one chat never hides another", () => {
    expect(threadHiddenThroughStorageKey(null, "thread-1")).toBeNull();
    expect(threadHiddenThroughStorageKey("user-1", null)).toBeNull();
    expect(threadHiddenThroughStorageKey("user-1", "thread-1")).toBe(
      "livingbot:thread-hidden-through:user-1:thread-1",
    );
  });

  it("remembers the floor and forgets it again", () => {
    stubStorage();
    try {
      expect(readThreadHiddenThrough("user-1", "thread-1")).toBeNull();
      writeThreadHiddenThrough("user-1", "thread-1", 42);
      expect(readThreadHiddenThrough("user-1", "thread-1")).toBe(42);
      expect(readThreadHiddenThrough("user-1", "thread-2")).toBeNull();
      writeThreadHiddenThrough("user-1", "thread-1", null);
      expect(readThreadHiddenThrough("user-1", "thread-1")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ignores a stored value that is not a seq", () => {
    const store = stubStorage();
    try {
      store.set(threadHiddenThroughStorageKey("user-1", "thread-1")!, "not-a-seq");
      expect(readThreadHiddenThrough("user-1", "thread-1")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps working when storage is unavailable", () => {
    vi.stubGlobal("window", {
      get localStorage() {
        throw new Error("Storage unavailable");
      },
    });
    try {
      expect(readThreadHiddenThrough("user-1", "thread-1")).toBeNull();
      expect(() => writeThreadHiddenThrough("user-1", "thread-1", 3)).not.toThrow();
      expect(readThreadHiddenThrough("user-1", "thread-1")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("hidden message floor", () => {
  const messages = [{ seq: 0 }, { seq: 3 }, { seq: 7 }, { seq: 9 }];

  it("hides everything at or below the floor and shows what came after", () => {
    expect(messagesAboveFloor(messages, null)).toEqual(messages);
    expect(messagesAboveFloor(messages, 7)).toEqual([{ seq: 9 }]);
    expect(messagesAboveFloor(messages, 9)).toEqual([]);
  });

  it("reads the newest seq the chat currently holds", () => {
    expect(newestMessageSeq(messages)).toBe(9);
    expect(newestMessageSeq([{ seq: 4 }, { seq: 2 }])).toBe(4);
    expect(newestMessageSeq([])).toBeNull();
  });
});
