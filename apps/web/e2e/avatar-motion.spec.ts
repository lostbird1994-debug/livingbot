import { expect, test } from "@playwright/test";
import { captureScreenshot } from "./helpers";

test("photo working avatars show a visible ring while idle avatars stay plain", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/e2e/fixtures/avatar-motion.html");

  const working = page.locator(".avatar-working");
  await expect(working).toBeVisible();
  await expect(working).toHaveAttribute("data-working", "true");
  const picture = working.locator(".livingbot-bot-avatar-picture");
  const ring = working.locator(".livingbot-bot-avatar-ring");
  await expect(picture).toBeVisible();
  await expect(ring).toBeVisible();

  const overflow = await working.evaluate((el) => getComputedStyle(el).overflowX);
  const pictureOverflow = await picture.evaluate((el) => getComputedStyle(el).overflowX);
  const ringAnimation = await ring.evaluate((el: SVGElement) => getComputedStyle(el).animationName);
  const ringColor = await ring.locator("circle").evaluate((el) => getComputedStyle(el).stroke);
  const pictureAnimation = await picture.evaluate((el) => getComputedStyle(el).animationName);
  const workingColor = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--status-working)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  expect(overflow).not.toBe("hidden");
  expect(pictureOverflow).toBe("hidden");
  expect(ringAnimation).toBe("livingbot-avatar-spin");
  expect(ringColor).toBe(workingColor);
  expect(pictureAnimation).toBe("livingbot-avatar-breathe");
  const firstPictureTransform = await picture.evaluate((el) => getComputedStyle(el).transform);
  await page.waitForTimeout(300);
  const secondPictureTransform = await picture.evaluate((el) => getComputedStyle(el).transform);
  expect(secondPictureTransform).not.toBe(firstPictureTransform);

  const idle = page.locator(".avatar-idle");
  await expect(idle).toHaveAttribute("data-working", "false");
  await expect(idle.locator(".livingbot-bot-avatar-ring")).toHaveCount(0);
  await expect(idle.locator(".livingbot-bot-avatar-picture")).toHaveCSS("animation-name", "none");
  await captureScreenshot(page, testInfo, "avatar-photo-working-and-idle");
});

test("photo avatar animations stay still when reduced motion is enabled", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/e2e/fixtures/avatar-motion.html");

  const avatar = page.locator(".avatar-working");
  await expect(avatar).toBeVisible();
  await expect(avatar).toHaveAttribute("data-working", "true");

  const ring = avatar.locator(".livingbot-bot-avatar-ring");
  const picture = avatar.locator(".livingbot-bot-avatar-picture");
  await expect(ring).toBeVisible();
  const snapshot = () =>
    Promise.all([
      ring.evaluate((el: SVGElement) => ({
        animationName: getComputedStyle(el).animationName,
        transform: getComputedStyle(el).transform,
      })),
      picture.evaluate((el) => ({
        animationName: getComputedStyle(el).animationName,
        transform: getComputedStyle(el).transform,
      })),
    ]);
  const first = await snapshot();
  await page.waitForTimeout(300);
  const second = await snapshot();

  expect(first[0]?.animationName).toBe("none");
  expect(first[1]?.animationName).toBe("none");
  expect(second).toEqual(first);
});

test("companion avatars idle calmly, think while working, and pause offscreen or hidden", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const avatar = page.locator(".avatar-organic");
  await expect(avatar).toBeVisible();
  await expect(avatar).toHaveClass(/livingbot-companion-avatar/);
  await expect(avatar).toHaveAttribute("data-character", /.+/);

  const state = () =>
    avatar.evaluate((svg) => {
      const style = (selector: string) => {
        const element = svg.querySelector<SVGElement>(selector);
        if (!element) return null;
        const computed = getComputedStyle(element);
        return {
          opacity: computed.opacity,
          animationName: computed.animationName,
          playState: computed.animationPlayState,
        };
      };
      return {
        paused: svg.getAttribute("data-paused"),
        body: style(".lbc-body"),
        think: style(".lbc-think"),
        thinkDot: style(".lbc-think circle"),
      };
    });

  // Idle: the body breathes, the think dots stay hidden and still.
  const idle = await state();
  expect(idle.body?.animationName).toBe("lbc-breathe");
  expect(idle.body?.playState).toBe("running");
  expect(idle.think?.opacity).toBe("0");
  expect(idle.thinkDot?.animationName).toBe("none");

  // Working: think dots fade in and pulse.
  await avatar.evaluate((svg) => {
    svg.parentElement!.querySelector("button")!.click();
  });
  await expect(avatar).toHaveAttribute("data-working", "true");
  await expect.poll(async () => (await state()).think?.opacity).toBe("1");
  const working = await state();
  expect(working.thinkDot?.animationName).toBe("lbc-think-pulse");
  expect(working.thinkDot?.playState).toBe("running");

  // Offscreen and hidden pages hold every animation still.
  await avatar.evaluate((svg) => {
    svg.closest<HTMLElement>(".avatar-example")!.style.marginTop = "2200px";
  });
  await expect(avatar).toHaveAttribute("data-paused", "true");
  expect((await state()).body?.playState).toBe("paused");
  expect((await state()).thinkDot?.playState).toBe("paused");
  await avatar.evaluate((svg) => {
    svg.closest<HTMLElement>(".avatar-example")!.style.marginTop = "0";
  });
  await expect(avatar).toHaveAttribute("data-paused", "false");
  expect((await state()).body?.playState).toBe("running");

  const setHidden = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await setHidden(true);
  await expect(avatar).toHaveAttribute("data-paused", "true");
  expect((await state()).body?.playState).toBe("paused");
  await setHidden(false);
  await expect(avatar).toHaveAttribute("data-paused", "false");
  expect((await state()).body?.playState).toBe("running");
});

test("companion avatars hold still when reduced motion is enabled", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const avatar = page.locator(".avatar-organic");
  await expect(avatar).toBeVisible();
  await expect(avatar).toHaveAttribute("data-paused", "true");
  const motion = await avatar.evaluate((svg) => {
    const computed = (selector: string) => {
      const style = getComputedStyle(svg.querySelector<SVGElement>(selector)!);
      return { animationName: style.animationName, transitionProperty: style.transitionProperty };
    };
    return { body: computed(".lbc-body"), eye: computed(".lbc-eye-open") };
  });
  expect(motion.body.animationName).toBe("none");
  expect(motion.eye.animationName).toBe("none");
});
