import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, openUserSettings, signup } from "./helpers";

test("Simplified Chinese is the only choice besides English, and it survives a reload", async ({
  page,
}, testInfo) => {
  await signup(page, `ui-locale-zh-${Date.now()}@livingbot.test`, "password12", "Locale QA");
  await completeOnboarding(page, testInfo);
  const settings = await openUserSettings(page);
  const picker = settings.getByTestId("ui-locale-select");
  await picker.click();
  await expect(page.getByRole("option", { name: "English", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "简体中文", exact: true })).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(2);

  await page.getByRole("option", { name: "简体中文", exact: true }).click();
  await expect(picker).toHaveText("简体中文");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await captureScreenshot(page, testInfo, "ui-locale-settings-zh");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.getByTestId("ui-locale-select")).toHaveText("简体中文");
  await page.getByTestId("ui-locale-select").click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});
