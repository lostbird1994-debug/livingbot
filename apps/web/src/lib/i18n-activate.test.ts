import { beforeEach, describe, expect, it, vi } from "vitest";
import { activateUiLocale, getActiveUiLocale, i18n, setCatalogLoadersForTests } from "./i18n";

vi.mock("./apply-ui-direction", () => ({
  applyUiDirection: vi.fn(),
}));

describe("activateUiLocale", () => {
  beforeEach(() => {
    setCatalogLoadersForTests(null);
    i18n.load("zh-CN", {});
    i18n.activate("zh-CN");
  });

  it("loads the Chinese catalog", async () => {
    setCatalogLoadersForTests({
      "zh-CN": async () => ({ messages: { Settings: "设置" } }),
    });
    const locale = await activateUiLocale("zh-CN");
    expect(locale).toBe("zh-CN");
    expect(getActiveUiLocale()).toBe("zh-CN");
    expect(i18n._({ id: "Settings", message: "Settings" })).toBe("设置");
  });

  it("falls back to an empty Chinese catalog when the catalog fails to load", async () => {
    setCatalogLoadersForTests({
      "zh-CN": async () => {
        throw new Error("catalog missing");
      },
    });
    const locale = await activateUiLocale("zh-CN");
    expect(locale).toBe("zh-CN");
    expect(i18n.locale).toBe("zh-CN");
  });
});
