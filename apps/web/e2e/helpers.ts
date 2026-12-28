import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";

export function isRealSandboxProvider(provider = process.env.SANDBOX_PROVIDER) {
  return (
    provider === "e2b" ||
    provider === "novita" ||
    provider === "daytona" ||
    provider === "boat" ||
    provider === "boxd"
  );
}

/**
 * A card inside the fit-content bubble frame fills its fixed width and shrinks only to the
 * frame's cap. A percentage width would resolve against the card's own content instead.
 */
export async function expectCardWidth(card: Locator, width: number) {
  const measured = await card.evaluate((element) => ({
    card: element.getBoundingClientRect().width,
    frame:
      element.closest('[data-testid="message-bubble-frame"]')?.getBoundingClientRect().width ??
      Number.NaN,
  }));
  expect(Math.abs(measured.card - Math.min(width, measured.frame))).toBeLessThan(1);
}

export async function captureScreenshot(page: Page, testInfo: TestInfo, name: string) {
  const screenshotPath = testInfo.outputPath(`${name}.png`);
  await page.screenshot({
    animations: "disabled",
    caret: "hide",
    fullPage: true,
    path: screenshotPath,
  });
  await testInfo.attach(name, { contentType: "image/png", path: screenshotPath });
}
