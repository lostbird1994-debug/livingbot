import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  activateUiLocale,
  getActiveUiLocale,
  i18n,
  setCatalogLoadersForTests,
  setUiLocale,
} from "./i18n";
import { UI_LOCALE_STORAGE_KEY } from "./ui-locale";

vi.mock("./apply-ui-direction", () => ({
  applyUiDirection: vi.fn(),
}));

function stubLocaleStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: () => null,
    length: 0,
  });
  return store;
}

type Messages = Record<string, string>;

const SETTINGS: Messages = { Settings: "Settings" };
const SETTINGS_ZH: Messages = { Settings: "设置" };

describe("activateUiLocale", () => {
  beforeEach(() => {
    setCatalogLoadersForTests(null);
    i18n.load("en", {});
    i18n.activate("en");
    vi.unstubAllGlobals();
  });

  it("falls back to English when the preferred catalog fails to load", async () => {
    setCatalogLoadersForTests({
      en: async () => ({ messages: SETTINGS }),
      "zh-CN": async () => {
        throw new Error("zh-CN catalog missing");
      },
    });

    const locale = await activateUiLocale("zh-CN");
    expect(locale).toBe("en");
    expect(getActiveUiLocale()).toBe("en");
    expect(i18n.locale).toBe("en");
    expect(i18n._({ id: "Settings", message: "Settings" })).toBe("Settings");
  });

  it("falls back to empty English when every catalog fails", async () => {
    setCatalogLoadersForTests({
      en: async () => {
        throw new Error("en missing");
      },
      "zh-CN": async () => {
        throw new Error("zh-CN missing");
      },
    });

    const locale = await activateUiLocale("zh-CN");
    expect(locale).toBe("en");
    expect(i18n.locale).toBe("en");
  });

  it("lets the latest locale selection win under concurrency", async () => {
    let resolveChinese!: (value: { messages: Messages }) => void;
    const chinesePromise = new Promise<{ messages: Messages }>((resolve) => {
      resolveChinese = resolve;
    });

    setCatalogLoadersForTests({
      en: async () => ({ messages: SETTINGS }),
      "zh-CN": async () => chinesePromise,
    });

    const first = activateUiLocale("zh-CN");
    const second = activateUiLocale("en");
    resolveChinese({ messages: SETTINGS_ZH });

    await expect(first).resolves.toBe("en");
    await expect(second).resolves.toBe("en");
    expect(getActiveUiLocale()).toBe("en");
    expect(i18n._({ id: "Settings", message: "Settings" })).toBe("Settings");
  });

  it("cancels a pending activation when re-selecting the already-active locale", async () => {
    let resolveChinese!: (value: { messages: Messages }) => void;
    const chinesePromise = new Promise<{ messages: Messages }>((resolve) => {
      resolveChinese = resolve;
    });

    setCatalogLoadersForTests({
      en: async () => ({ messages: SETTINGS }),
      "zh-CN": async () => chinesePromise,
    });

    await activateUiLocale("en");
    expect(getActiveUiLocale()).toBe("en");

    const pendingChinese = activateUiLocale("zh-CN");
    const backToEn = activateUiLocale("en");
    resolveChinese({ messages: SETTINGS_ZH });

    await expect(pendingChinese).resolves.toBe("en");
    await expect(backToEn).resolves.toBe("en");
    expect(getActiveUiLocale()).toBe("en");
    expect(i18n.locale).toBe("en");
    expect(i18n._({ id: "Settings", message: "Settings" })).toBe("Settings");
  });

  it("does not let a stale setUiLocale fallback overwrite the latest stored locale", async () => {
    const store = stubLocaleStorage();
    let resolveEnglish!: (value: { messages: Messages }) => void;
    const englishPromise = new Promise<{ messages: Messages }>((resolve) => {
      resolveEnglish = resolve;
    });

    setCatalogLoadersForTests({
      en: async () => englishPromise,
      "zh-CN": async () => ({ messages: SETTINGS_ZH }),
    });

    await activateUiLocale("zh-CN");
    const pendingEn = setUiLocale("en");
    const pendingChinese = setUiLocale("zh-CN");
    expect(store.get(UI_LOCALE_STORAGE_KEY)).toBe("zh-CN");

    resolveEnglish({ messages: SETTINGS });
    await expect(pendingEn).resolves.toBe("zh-CN");
    await expect(pendingChinese).resolves.toBe("zh-CN");
    expect(getActiveUiLocale()).toBe("zh-CN");
    expect(store.get(UI_LOCALE_STORAGE_KEY)).toBe("zh-CN");
  });
});
