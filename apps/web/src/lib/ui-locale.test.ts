import { describe, expect, it } from "vitest";
import {
  normalizeUiLocale,
  persistUiLocale,
  resolveUiLocale,
  UI_LOCALE_STORAGE_KEY,
} from "./ui-locale";

describe("Chinese-only UI locale", () => {
  it("uses 简体中文 for Chinese tags and for any other language", () => {
    expect(normalizeUiLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeUiLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeUiLocale("en-US")).toBe("zh-CN");
    expect(normalizeUiLocale("de-DE")).toBe("zh-CN");
    expect(normalizeUiLocale(null)).toBe("zh-CN");
  });

  it("resolves a saved choice and the default to 简体中文", () => {
    expect(resolveUiLocale({ stored: "en", envDefault: null, navigatorLanguage: null })).toBe(
      "zh-CN",
    );
    expect(resolveUiLocale({ stored: null, envDefault: null, navigatorLanguage: "zh-CN" })).toBe(
      "zh-CN",
    );
    expect(resolveUiLocale({ stored: null, envDefault: null, navigatorLanguage: null })).toBe(
      "zh-CN",
    );
  });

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
