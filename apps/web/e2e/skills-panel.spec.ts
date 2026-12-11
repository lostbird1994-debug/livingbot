import { expect, test } from "@playwright/test";
import { captureScreenshot } from "./helpers";

// The skills panel over synthetic skills: one row per skill with its subject line readable in
// full, and a drill-down whose header sits on the same column as the text below it. Every state
// here is also a picture the design review reads, so the assertions guard what those pictures show.
test.use({ viewport: { width: 1280, height: 1000 } });

const panel = (query: string) => `/e2e/fixtures/skills-panel.html?${query}`;
const rows = (page: import("@playwright/test").Page) => page.locator("ul button[title]");

test("a row opens one skill and the back control returns to the directory", async ({
  page,
}, testInfo) => {
  await page.goto(panel("view=list&width=384"));
  await expect(rows(page)).toHaveCount(5);
  // Each group counts itself, and the subject line survives whole rather than clamped in two lines.
  await expect(page.locator("section h3").first()).toHaveText("系统沉淀4");
  await expect(rows(page).first()).toContainText("先看金额与科目，再看跨月和补票。");
  await captureScreenshot(page, testInfo, "list-384");

  await page.locator("ul").getByTitle("expense-report-triage").click();
  await expect(page.getByRole("heading", { name: "报销单先分流的判定顺序" })).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await captureScreenshot(page, testInfo, "page-384");

  await page.locator("header button").first().click();
  await expect(rows(page)).toHaveCount(5);
});

// The detail page used to draw two left edges: a bar across the panel and a narrower body under
// it. Both now sit on one capped, centred column at every width the panel allows.
for (const width of [320, 384, 880]) {
  test(`the drill-down header sits on the body's column at ${width}px`, async ({ page }) => {
    await page.goto(panel(`view=page&width=${width}`));
    const header = await page.locator("header > div").boundingBox();
    const body = await page.locator("header + div").boundingBox();
    const meta = await page.locator("header + div span").first().boundingBox();
    expect(Math.abs(header!.x - body!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(header!.width - body!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(meta!.x - body!.x)).toBeLessThanOrEqual(1);
  });
}

test("a long directory scrolled to its end clears the panel's bottom edge", async ({
  page,
}, testInfo) => {
  await page.goto(panel("view=many&width=384"));
  await page.locator(".rk-scroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const scroller = await page.locator(".rk-scroll").boundingBox();
  const last = await rows(page).last().boundingBox();
  const clear = scroller!.y + scroller!.height - (last!.y + last!.height);
  expect(clear).toBeGreaterThan(24);
  await captureScreenshot(page, testInfo, "many-384-end");
});

test("hover and keyboard focus are visible on a row, in both themes", async ({
  page,
}, testInfo) => {
  await page.goto(panel("view=list&width=384"));
  const row = page.locator("ul").getByTitle("weekly-digest-builder");
  await row.hover();
  expect(await row.evaluate((el) => el.matches(":hover"))).toBe(true);
  await captureScreenshot(page, testInfo, "hover-384");

  // Tab from the top of the panel until a directory row holds focus: that is the only way a
  // keyboard user meets this list, and `:focus-visible` is what draws the ring.
  let reached = "";
  for (let press = 0; press < 16 && !reached; press += 1) {
    await page.keyboard.press("Tab");
    reached = await page.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.closest("ul")
        ? (document.activeElement!.getAttribute("title") ?? "")
        : "",
    );
  }
  expect(reached).toBe("expense-report-triage");
  expect(await page.evaluate(() => document.activeElement!.matches(":focus-visible"))).toBe(true);
  await captureScreenshot(page, testInfo, "focus-384");

  await page.goto(panel("view=list&width=384&theme=dark"));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await captureScreenshot(page, testInfo, "list-dark-384");
  await page.goto(panel("view=page&width=384&theme=dark"));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await captureScreenshot(page, testInfo, "page-dark-384");
});

test("an empty bot gets one line per group and no zero to read", async ({ page }, testInfo) => {
  await page.goto(panel("view=empty&width=384"));
  await expect(page.locator("section h3").first()).toHaveText("系统沉淀");
  await expect(page.getByText("系统还没有沉淀技能。")).toBeVisible();
  await expect(page.getByText("这个 Bot 还没总结出自己的技能。")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await captureScreenshot(page, testInfo, "empty-384");
});
