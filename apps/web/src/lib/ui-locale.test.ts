import { describe, expect, it } from "vitest";
import {
  normalizeUiLocale,
  persistUiLocale,
  resolveUiLocale,
  UI_LOCALE_STORAGE_KEY,
} from "./ui-locale";

describe("normalizeUiLocale", () => {
  it("maps regional tags onto the two supported locales", () => {
    expect(normalizeUiLocale("en-US")).toBe("en");
    expect(normalizeUiLocale("EN")).toBe("en");
    expect(normalizeUiLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeUiLocale("zh")).toBe("zh-CN");
    expect(normalizeUiLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeUiLocale("zh-Hans-SG")).toBe("zh-CN");
    expect(normalizeUiLocale("zh-SG")).toBe("zh-CN");
    expect(normalizeUiLocale("zh_cn")).toBe("zh-CN");
    expect(normalizeUiLocale(" ZH-cn ")).toBe("zh-CN");
    expect(normalizeUiLocale("zh_Hans_CN")).toBe("zh-CN");
  });

  it("serves a Traditional Chinese reader from the Simplified catalog", () => {
    for (const tag of ["zh-TW", "zh_TW", "zh-HK", "zh-MO", "zh-Hant", "zh-Hant-HK"]) {
      expect(normalizeUiLocale(tag), tag).toBe("zh-CN");
    }
  });

  it("falls back to English for locales the app does not ship", () => {
    expect(normalizeUiLocale("de-DE")).toBe("en");
    expect(normalizeUiLocale("ko-KR")).toBe("en");
    expect(normalizeUiLocale("ja-JP")).toBe("en");
    expect(normalizeUiLocale("sv-SE")).toBe("en");
    expect(normalizeUiLocale("")).toBe("en");
    expect(normalizeUiLocale(null)).toBe("en");
  });
});

describe("resolveUiLocale", () => {
  it("prefers the saved choice over env and navigator", () => {
    expect(
      resolveUiLocale({
        stored: "zh-CN",
        envDefault: "en",
        navigatorLanguage: "en-US",
      }),
    ).toBe("zh-CN");
  });

  it("uses VITE_DEFAULT_UI_LOCALE when nothing is saved", () => {
    expect(
      resolveUiLocale({
        stored: null,
        envDefault: "zh-Hans-CN",
        navigatorLanguage: "en-US",
      }),
    ).toBe("zh-CN");
  });

  it("uses navigator.language next, then English", () => {
    expect(resolveUiLocale({ stored: null, envDefault: null, navigatorLanguage: "zh-CN" })).toBe(
      "zh-CN",
    );
    expect(resolveUiLocale({ stored: null, envDefault: null, navigatorLanguage: "zh-TW" })).toBe(
      "zh-CN",
    );
    expect(resolveUiLocale({ stored: null, envDefault: null, navigatorLanguage: "en-US" })).toBe(
      "en",
    );
    expect(resolveUiLocale({ stored: null, envDefault: null, navigatorLanguage: "de-DE" })).toBe(
      "en",
    );
    expect(resolveUiLocale({ stored: null, envDefault: null, navigatorLanguage: null })).toBe("en");
  });

  it("reads localStorage via the storage helper", () => {
    const storage = {
      getItem: (key: string) => (key === UI_LOCALE_STORAGE_KEY ? "zh-CN" : null),
    };
    expect(resolveUiLocale({ storage, envDefault: null, navigatorLanguage: null })).toBe("zh-CN");
  });

  it("ignores a saved locale the app no longer ships", () => {
    expect(resolveUiLocale({ stored: "de", envDefault: null, navigatorLanguage: "zh-CN" })).toBe(
      "en",
    );
  });
});

describe("persistUiLocale", () => {
  it("writes the storage key", () => {
    const store = new Map<string, string>();
    persistUiLocale("zh-CN", {
      setItem: (key, value) => {
        store.set(key, value);
      },
    });
    expect(store.get(UI_LOCALE_STORAGE_KEY)).toBe("zh-CN");
  });
});
