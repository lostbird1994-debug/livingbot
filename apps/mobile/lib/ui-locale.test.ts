import { describe, expect, it } from "vitest";
import { normalizeUiLocale, resolveUiLocale } from "./ui-locale";

describe("normalizeUiLocale", () => {
  it("keeps explicit English and maps everything else to 简体中文", () => {
    expect(normalizeUiLocale("en")).toBe("en");
    expect(normalizeUiLocale("en-US")).toBe("en");
    expect(normalizeUiLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeUiLocale("zh-TW")).toBe("zh-CN");
    expect(normalizeUiLocale("zh-Hant")).toBe("zh-CN");
    expect(normalizeUiLocale("de-DE")).toBe("zh-CN");
    expect(normalizeUiLocale("ru")).toBe("zh-CN");
    expect(normalizeUiLocale(null)).toBe("zh-CN");
  });
});

describe("resolveUiLocale", () => {
  it("uses a saved English choice, and 简体中文 otherwise", () => {
    expect(resolveUiLocale({ stored: "en" })).toBe("en");
    expect(resolveUiLocale({ stored: "zh-CN" })).toBe("zh-CN");
    expect(resolveUiLocale({ stored: "de-DE" })).toBe("zh-CN");
    expect(resolveUiLocale({ envDefault: "en-GB" })).toBe("en");
    expect(resolveUiLocale({ deviceLanguage: "ja-JP" })).toBe("zh-CN");
    expect(resolveUiLocale({})).toBe("zh-CN");
  });
});
