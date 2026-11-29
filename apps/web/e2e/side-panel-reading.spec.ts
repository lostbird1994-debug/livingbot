import { expect, test } from "@playwright/test";
import { captureScreenshot } from "./helpers";

// The panel docks beside the chat and narrows it instead of floating over the text at any
// window wide enough to keep the chat's minimum width.
for (const scenario of [
  { width: 1470, chat: "default", size: "default" },
  { width: 1470, chat: "wide", size: "default" },
  { width: 1100, chat: "default", size: "default" },
  { width: 1470, chat: "default", size: "largest" },
  { width: 1800, chat: "wide", size: "default" },
]) {
  test(`side panel narrows the chat and keeps the reading position at ${scenario.width}/${scenario.chat}/${scenario.size}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: scenario.width, height: 850 });
    await page.goto("/e2e/fixtures/side-panel-reading.html");
    const scroller = page.getByTestId("transcript");
    await expect(scroller.locator("[data-message-id]")).toHaveCount(24);
    await page.getByRole("combobox", { name: "Chat width" }).selectOption(scenario.chat);
    await page.getByRole("combobox", { name: "Text size" }).selectOption(scenario.size);
    const row = scroller.locator('[data-message-id="reading-5-bot"]');
    // Let the reading measure re-wrap before the reader takes their place.
    await page.waitForTimeout(300);
    await row.evaluate((element) => element.scrollIntoView({ block: "start" }));
    await expect(row).toBeInViewport();
    await page.waitForTimeout(250);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const baseline = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
      const row = scroller.querySelector<HTMLElement>('[data-message-id="reading-5-bot"]')!;
      return {
        width: scroller.clientWidth,
        top: row.getBoundingClientRect().y,
      };
    });
    const panel = page.getByTestId("side-panel");
    for (const open of [true, false, true]) {
      const { widths, top } = await page.evaluate(async () => {
        const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
        const row = scroller.querySelector<HTMLElement>('[data-message-id="reading-5-bot"]')!;
        const button = [...document.querySelectorAll("button")].find(
          (element) => element.textContent === "Toggle panel",
        )!;
        button.click();
        // Sampling the width each frame is what proves the chat moves one way only. Reading
        // the row's box each frame would itself force a layout pass and blur the result.
        const widths: number[] = [];
        const started = performance.now();
        await new Promise<void>((resolve) => {
          function sample() {
            widths.push(scroller.clientWidth);
            if (performance.now() - started < 400) requestAnimationFrame(sample);
            else resolve();
          }
          requestAnimationFrame(sample);
        });
        return { widths, top: row.getBoundingClientRect().y };
      });
      const settled = { width: widths.at(-1)!, top };
      if (open) {
        // Docked, so the panel takes its width from the chat's column and never covers it.
        expect(await panel.getAttribute("data-overlay")).toBeNull();
        expect(Math.abs(settled.width - (baseline.width - 384))).toBeLessThanOrEqual(1);
      } else {
        expect(Math.abs(settled.width - baseline.width)).toBeLessThanOrEqual(1);
      }
      // Only the wrapping changes; the anchored message stays where the reader left it.
      expect(Math.abs(settled.top - baseline.top)).toBeLessThan(24);
      await expect(row).toBeInViewport();
      // The chat width moves in one direction per toggle, never part-way and back.
      const monotonic = widths.every(
        (value, index) => index === 0 || (open ? value <= widths[index - 1]! : value >= widths[index - 1]!),
      );
      expect(monotonic).toBe(true);
    }
    // After the toggles: a full-page capture resizes the viewport, so it cannot run mid-cycle.
    await captureScreenshot(
      page,
      testInfo,
      `reading-${scenario.width}-${scenario.chat}-${scenario.size}`,
    );
  });
}
