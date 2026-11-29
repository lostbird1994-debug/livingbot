import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, openBotPanelTab, signup } from "./helpers";

test("reading fixture keeps the conversation moving smoothly as the panel opens", async ({
  page,
}, testInfo) => {
  for (const width of [1470, 1000]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/e2e/fixtures/side-panel-reading.html");
    const toggle = page.getByRole("button", { name: "Toggle panel" });
    await expect(toggle).toBeVisible();
    const panel = page.getByTestId("side-panel");
    const dock = panel.locator("xpath=preceding-sibling::div[1]");
    await expect(dock).toHaveCSS("width", "0px");
    const message = page.getByTestId("message-bubble-frame").last();
    const startX = (await message.boundingBox())!.x;
    await captureScreenshot(page, testInfo, `side-panel-reading-${width}-closed`);

    await toggle.click();
    await expect.poll(async () => (await dock.boundingBox())!.width).toBeGreaterThan(0);
    const movingWidth = (await dock.boundingBox())!.width;
    if (movingWidth < (width === 1470 ? 384 : 364)) {
      const duringPath = testInfo.outputPath(`side-panel-reading-${width}-during.png`);
      await page.screenshot({ path: duringPath, fullPage: true });
      await testInfo.attach(`side-panel-reading-${width}-during`, {
        contentType: "image/png",
        path: duringPath,
      });
    }
    const samples = await page.evaluate(async () => {
      const panel = document.querySelector('[data-testid="side-panel"]');
      const dock = panel?.previousElementSibling;
      const message = document.querySelectorAll('[data-testid="message-bubble-frame"]');
      const lastMessage = message.item(message.length - 1);
      if (!(dock instanceof HTMLElement) || !(lastMessage instanceof HTMLElement)) {
        throw new Error("The conversation or panel dock is missing");
      }
      const points: Array<{ dock: number; messageX: number }> = [];
      const started = performance.now();
      await new Promise<void>((resolve) => {
        const sample = (now: number) => {
          points.push({
            dock: dock.getBoundingClientRect().width,
            messageX: lastMessage.getBoundingClientRect().x,
          });
          if (now - started >= 300) resolve();
          else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      return points;
    });
    const targetDock = width === 1470 ? 384 : 364;
    const dockWidths = samples.map((point) => point.dock);
    const messageXs = samples.map((point) => point.messageX);
    expect(dockWidths.some((value) => value > 0 && value < targetDock)).toBe(true);
    expect(dockWidths.at(-1)).toBe(targetDock);
    expect(dockWidths.every((value, index) => index === 0 || value >= dockWidths[index - 1]!)).toBe(
      true,
    );
    expect(messageXs[0]!).toBeLessThan(startX);
    expect(messageXs.every((value, index) => index === 0 || value <= messageXs[index - 1]!)).toBe(
      true,
    );
    const largestStep = Math.max(
      ...messageXs.slice(1).map((value, index) => Math.abs(value - messageXs[index]!)),
    );
    expect(largestStep).toBeLessThan(20);
    await captureScreenshot(page, testInfo, `side-panel-reading-${width}-open`);
  }
});

test("computer rail resizes its preview and remembers width", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await signup(
    page,
    `computer-prefs-${Date.now()}@livingbot.test`,
    "password12",
    "Computer Preferences",
  );
  await completeOnboarding(page);
  await openBotPanelTab(page, "Computer");
  const panel = page.getByTestId("side-panel");
  const separator = page.getByRole("separator", { name: "Resize panel" });
  await expect(separator).toBeVisible();
  await expect(panel).toHaveCSS("width", "384px");
  const before = (await page.getByTestId("computer-preview").boundingBox())!;
  // Wait for the handle to settle and receive pointer events before dragging.
  await separator.hover({ position: { x: 3, y: 100 } });
  const handle = (await separator.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(handle.x - 250, handle.y + 100, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(600);
  const after = (await page.getByTestId("computer-preview").boundingBox())!;
  expect(after.width).toBeGreaterThan(before.width + 200);
  await page.reload();
  await page.getByTestId("bot-settings-trigger").waitFor({ state: "visible" });
  if ((await page.getByTestId("side-panel").getAttribute("data-panel")) === "closed") {
    await openBotPanelTab(page, "Computer");
  }
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(600);
  const preferredWidth = await page.evaluate(() =>
    Number(localStorage.getItem("rakazo:right-panel-width")),
  );
  await expect
    .poll(async () => Math.round((await panel.boundingBox())!.width))
    .toBe(preferredWidth);
  await page.setViewportSize({ width: 1000, height: 1000 });
  await expect(separator).toHaveAttribute("aria-valuemax", "364");
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(364);
  expect(await page.evaluate(() => localStorage.getItem("rakazo:right-panel-width"))).toBe(
    String(preferredWidth),
  );
  await page.setViewportSize({ width: 1500, height: 1000 });
  await expect(separator).toHaveAttribute("aria-valuemax", "864");
  await expect
    .poll(async () => Math.round((await panel.boundingBox())!.width))
    .toBe(preferredWidth);
  await captureScreenshot(page, testInfo, "computer-resizable-rail");
  await separator.focus();
  await page.keyboard.press("Home");
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(320);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(separator).not.toBeVisible();
  await expect(panel).toBeVisible();
  expect((await panel.boundingBox())!.width).toBeLessThanOrEqual(390);
});

test("phone composer menu and settings panel stay tappable", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signup(page, `phone-settings-${Date.now()}@livingbot.test`, "password12", "Phone Settings");
  await completeOnboarding(page);
  await page.getByRole("combobox", { name: /^Message/ }).fill("/");
  // Tap at the start edge, where the sidebar swipe strip runs beside the chat.
  await page
    .getByTestId("slash-picker")
    .getByRole("button", { name: "Chat Settings" })
    .click({ position: { x: 4, y: 8 }, timeout: 5_000 });
  const settings = page.getByTestId("bot-settings");
  await expect(settings).toBeVisible();
  await settings.getByRole("tab", { name: "Advanced", exact: true }).click();
  // Trial clicks fail when another element, like the composer, would receive the tap.
  for (const name of ["Export", "Clear conversation"]) {
    await settings
      .getByRole("button", { name, exact: true })
      .click({ trial: true, timeout: 5_000 });
  }
  await captureScreenshot(page, testInfo, "bot-settings-mobile");
});
