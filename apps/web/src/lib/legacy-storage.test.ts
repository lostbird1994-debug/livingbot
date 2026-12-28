import { afterEach, describe, expect, it, vi } from "vitest";
import { migrateLegacyStorageKeys } from "./legacy-storage.js";

function memoryStorage(initial: Record<string, string>) {
  const entries = new Map(Object.entries(initial));
  return {
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
    dump: () => Object.fromEntries(entries),
  };
}

describe("legacy storage migration", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("moves upstream-named browser preferences into the LivingBot namespace", () => {
    const storage = memoryStorage({
      "rakazo.uiAppearance": "dark",
      "rakazo:chat-draft": "hello",
      "rakazo-unrelated": "stays",
      "livingbot.locale": "zh-CN",
    });
    vi.stubGlobal("window", { localStorage: storage });
    migrateLegacyStorageKeys();
    expect(storage.dump()).toEqual({
      "rakazo-unrelated": "stays",
      "livingbot.locale": "zh-CN",
      "livingbot.uiAppearance": "dark",
      "livingbot:chat-draft": "hello",
    });
  });

  it("keeps a value already written under the new name", () => {
    const storage = memoryStorage({
      "rakazo.uiAppearance": "dark",
      "livingbot.uiAppearance": "light",
    });
    vi.stubGlobal("window", { localStorage: storage });
    migrateLegacyStorageKeys();
    expect(storage.dump()).toEqual({ "livingbot.uiAppearance": "light" });
  });

  it("survives storage that refuses access", () => {
    vi.stubGlobal("window", {
      get localStorage() {
        throw new Error("blocked");
      },
    });
    expect(() => migrateLegacyStorageKeys()).not.toThrow();
  });
});
