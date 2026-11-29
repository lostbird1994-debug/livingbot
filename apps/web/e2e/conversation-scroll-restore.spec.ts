import { expect, test } from "@playwright/test";
import { activeBotId, captureScreenshot, completeOnboarding, rpc, signup } from "./helpers";

test("returns to the same message after switching conversations and resizing", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const stamp = Date.now();
  await signup(page, `scroll-restore-${stamp}@livingbot.test`, "password12", "Scroll Restore");
  await completeOnboarding(page);
  await page.goto("/app");
  await page.waitForURL(/\/app\/[^/]+$/);

  const chiefId = activeBotId(page);
  const other = await rpc<{ id: string }>(page, "bots/create", {
    name: "Scroll Check",
    description: "",
    instructions: "",
    notifyOnFinish: true,
  });
  await page.reload();
  const chiefRow = page.locator(`[data-roster-bot-id="${chiefId}"]`);
  const otherRow = page.locator(`[data-roster-bot-id="${other.id}"]`);
  await expect(chiefRow).toBeVisible();
  await expect(otherRow).toBeVisible();

  const transcript = page.getByTestId("transcript");
  const userMessages = transcript.getByTestId("message-user-bubble");
  for (let index = 0; index < 8; index++) {
    const marker = `scroll-marker-${index}-${stamp}`;
    await rpc(page, "threads/send", {
      botId: chiefId,
      text: `${marker}\nline two\nline three\nline four`,
      clientNonce: `scroll-${stamp}-${index}`,
    });
    await rpc(page, "threads/stop", { botId: chiefId });
    await expect(userMessages.filter({ hasText: marker })).toHaveCount(1, { timeout: 30_000 });
  }
  const rows = transcript.locator("[data-message-id]");
  await expect.poll(() => rows.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(8);
  await expect
    .poll(() => transcript.evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);

  const anchor = rows.nth(3);
  await anchor.scrollIntoViewIfNeeded();
  const saved = await transcript.evaluate((element) => {
    const viewport = element.getBoundingClientRect();
    const row = [...element.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (candidate) => candidate.getBoundingClientRect().bottom > viewport.top,
    );
    if (!row?.dataset.messageId) throw new Error("No first visible message found");
    return {
      id: row.dataset.messageId,
      offset: row.getBoundingClientRect().top - viewport.top,
    };
  });
  // Let the browser dispatch the scroll event that writes this spot before React unmounts it.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

  await otherRow.click();
  await expect(page).toHaveURL(new RegExp(`/app/${other.id}$`));
  await page.setViewportSize({ width: 1024, height: 800 });
  await chiefRow.click();
  await expect(page).toHaveURL(new RegExp(`/app/${chiefId}$`));

  await expect
    .poll(
      () =>
        transcript.evaluate((element, id) => {
          const viewport = element.getBoundingClientRect();
          const row = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
          return row ? row.getBoundingClientRect().top - viewport.top : null;
        }, saved.id),
      { timeout: 20_000 },
    )
    .toBeCloseTo(saved.offset, 0);
  await captureScreenshot(page, testInfo, "conversation-scroll-restored");
});
