import { expect, test } from "@playwright/test";
import { captureScreenshot } from "./helpers";

const VISIBLE_TURNS = 25;

test("reflow keeps the visible timestamp still even when the reader was at the tail", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1080, height: 500 });
  await page.goto("/e2e/fixtures/chat-turn-rail.html");
  const scroller = page.getByTestId("transcript");
  await expect(scroller.locator("[data-message-id]")).toHaveCount(56);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  // Wait for the scroll/scrollend handlers to establish the tail position.
  await expect
    .poll(() =>
      scroller.evaluate(
        (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(1);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const anchor = await scroller.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const row = [
      ...element.querySelectorAll<HTMLElement>("[data-message-id], [data-testid=time-separator]"),
    ].find((row) => row.getBoundingClientRect().bottom > top)!;
    row.dataset.resizeTestAnchor = "true";
    return row.getBoundingClientRect().top - top;
  });
  await page.setViewportSize({ width: 420, height: 500 });
  await expect
    .poll(() =>
      scroller
        .evaluate((element) => {
          const row = element.querySelector<HTMLElement>("[data-resize-test-anchor]")!;
          return row.getBoundingClientRect().top - element.getBoundingClientRect().top;
        })
        .then((offset) => Math.abs(offset - anchor)),
    )
    .toBeLessThan(1);
  expect(
    await scroller.evaluate(
      (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
    ),
  ).toBeGreaterThan(1);
  await page.setViewportSize({ width: 1080, height: 500 });
  await expect
    .poll(() =>
      scroller.evaluate((element) => {
        const row = element.querySelector<HTMLElement>("[data-resize-test-anchor]")!;
        return row.getBoundingClientRect().top - element.getBoundingClientRect().top;
      }),
    )
    .toBeCloseTo(anchor, 0);
});

test("the margin names each turn and gives way on a narrow window", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1080, height: 820 });
  await page.goto("/e2e/fixtures/chat-turn-rail.html");
  const rail = page.getByTestId("turn-rail");
  const items = rail.locator("[data-turn-id]");
  await expect(items).toHaveCount(28);

  // At most twenty-five lines fit in the margin, and the turn being read is one of them.
  const strip = await rail.evaluate((element) => {
    const panel = element.querySelector<HTMLElement>(".rk-turn-rail-panel")!;
    const style = getComputedStyle(element);
    const top =
      panel.getBoundingClientRect().top +
      Number.parseFloat(style.getPropertyValue("--rk-turn-rail-closed-inset-y"));
    const height = Number.parseFloat(style.getPropertyValue("--rk-turn-rail-compact-height"));
    const lines = [...element.querySelectorAll(".rk-turn-rail-indicator")].map((line) =>
      line.getBoundingClientRect(),
    );
    const current = element
      .querySelector("[aria-current=location] .rk-turn-rail-indicator")!
      .getBoundingClientRect();
    return {
      top,
      height,
      shown: lines.filter(
        (line) => line.top + line.height / 2 > top && line.top + line.height / 2 < top + height,
      ).length,
      currentTop: current.top,
    };
  });
  expect(strip.shown).toBe(VISIBLE_TURNS);
  expect(strip.currentTop).toBeGreaterThan(strip.top);
  expect(strip.currentTop).toBeLessThan(strip.top + strip.height);
  await expect(rail.locator("[aria-current=location]")).toHaveCount(1);
  await captureScreenshot(page, testInfo, "turn-rail-wide");

  // Pointing at the margin opens the list; a name then opens its turn at the top of the viewport.
  await rail.hover();
  await expect(rail).toHaveClass(/rk-turn-rail--open/);
  const target = items.nth(3);
  const targetId = await target.getAttribute("data-turn-id");
  await target.click();
  await expect(rail.locator("[aria-current=location]")).toHaveAttribute(
    "data-turn-id",
    targetId ?? "",
  );
  const scroller = page.getByTestId("transcript");
  const offset = await page.evaluate((id) => {
    const scroll = document.querySelector("[data-testid=transcript]");
    const row = document.querySelector(`[data-message-id="${id}"]`);
    if (!scroll || !row) return null;
    return Math.round(row.getBoundingClientRect().top - scroll.getBoundingClientRect().top);
  }, targetId);
  expect(offset).not.toBeNull();
  expect(offset!).toBeLessThan(40);
  await expect(scroller).toBeVisible();

  // Too narrow for both: the column takes no lane at all and the text stays centred.
  await page.setViewportSize({ width: 760, height: 820 });
  await expect(rail).toBeHidden();
  await captureScreenshot(page, testInfo, "turn-rail-narrow");
});

test("the saved count controls the visible rows and the switch releases the margin", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1080, height: 820 });
  await page.addInitScript(() => {
    localStorage.setItem("livingbot.turnTitleCount", "5");
  });
  await page.goto("/e2e/fixtures/chat-turn-rail.html");
  const rail = page.getByTestId("turn-rail");
  // Five lines, and the line being read is inside them however far down the chat it sits.
  const strip = await rail.evaluate((element) => {
    const panel = element.querySelector<HTMLElement>(".rk-turn-rail-panel")!;
    const style = getComputedStyle(element);
    const top =
      panel.getBoundingClientRect().top +
      Number.parseFloat(style.getPropertyValue("--rk-turn-rail-closed-inset-y"));
    const height = Number.parseFloat(style.getPropertyValue("--rk-turn-rail-compact-height"));
    const lines = [...element.querySelectorAll(".rk-turn-rail-indicator")].map((line) =>
      line.getBoundingClientRect(),
    );
    const current = element
      .querySelector("[aria-current=location] .rk-turn-rail-indicator")!
      .getBoundingClientRect();
    return {
      height,
      shown: lines.filter(
        (line) => line.top + line.height / 2 > top && line.top + line.height / 2 < top + height,
      ).length,
      currentTop: current.top,
      currentBottom: current.bottom,
      top,
    };
  });
  expect(strip.height).toBe(4 * 14 + 26);
  expect(strip.shown).toBe(5);
  expect(strip.currentTop).toBeGreaterThanOrEqual(strip.top - 0.5);
  expect(strip.currentBottom).toBeLessThanOrEqual(strip.top + strip.height + 0.5);
  await captureScreenshot(page, testInfo, "turn-rail-five");

  const lane = (await page.getByTestId("transcript").boundingBox())!;
  await page.evaluate(() => {
    localStorage.setItem("livingbot.showTurnTitles", "off");
  });
  await page.reload();
  await expect(page.getByTestId("turn-rail")).toHaveCount(0);
  // Without the margin the chat takes the lane back.
  const released = (await page.getByTestId("transcript").boundingBox())!;
  expect(Math.round(lane.x - released.x)).toBe(40);
});

test("the margin is reachable from the keyboard, and returns there", async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 820 });
  await page.goto("/e2e/fixtures/chat-turn-rail.html");
  const rail = page.getByTestId("turn-rail");
  const entrance = rail.locator(".rk-turn-rail-hit");

  // The entrance comes before the list, so tabbing from it reaches the names rather than the chat.
  await entrance.focus();
  await expect(rail).toHaveClass(/rk-turn-rail--open/);
  await page.keyboard.press("Tab");
  await expect(rail.locator("[data-turn-id]").first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rail.locator("[data-turn-id]").nth(1)).toBeFocused();

  // Escape folds the list and leaves the caret on the entrance it started from.
  await page.keyboard.press("Escape");
  await expect(rail).not.toHaveClass(/rk-turn-rail--open/);
  await expect(entrance).toBeFocused();
});
