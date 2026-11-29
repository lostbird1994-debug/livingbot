import { expect, test } from "@playwright/test";
import { captureScreenshot } from "./helpers";

test("failed picture keeps its position, previews before upload, and can send as a file", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/e2e/fixtures/pending-messages.html");
  const pending = page.getByTestId("pending-message-bubble");
  const newer = page.locator('[data-message-id="newer"]');
  await expect(pending).toContainText("Here is the original picture.");
  await expect(page.getByTestId("reply-parent-preview")).toHaveCount(2);
  await expect(page.getByTestId("reply-parent-preview").first()).toContainText("Chief:");
  expect((await pending.boundingBox())!.y).toBeLessThan((await newer.boundingBox())!.y);
  const image = page.getByRole("button", { name: "picture.svg", exact: true });
  await image.hover();
  const preview = page.getByRole("img", { name: "picture.svg" });
  await expect(preview).toBeVisible();
  expect((await preview.boundingBox())!.width).toBeGreaterThan(500);
  await captureScreenshot(page, testInfo, "pending-picture-hover");
  await image.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Close image preview" }).click();
  await page.getByRole("button", { name: "Send as file", exact: true }).click();
  await expect(page.getByTestId("pending-message-failure")).toHaveCount(0);
  await expect(pending).toContainText("Here is the original picture.");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "picture.svg", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 390);
  await captureScreenshot(page, testInfo, "pending-picture-mobile");
});
