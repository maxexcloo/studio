import type { Page } from "@playwright/test";

import { chatRuns, expect, isPhone, open, test, unique } from "./fixtures";

/** Scrolls the tallest scroller in view down a little and returns a reader of its offset. */
async function scrollDown(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = [...document.querySelectorAll<HTMLElement>("*")]
          .filter(
            (e) =>
              e.scrollHeight > e.clientHeight + 100 &&
              e.offsetParent &&
              !e.closest("[inert]") &&
              /auto|scroll/.test(getComputedStyle(e).overflowY),
          )
          .sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
        if (!el) return false;
        el.scrollTop = 100;
        Object.assign(window, { scrolled: el });
        return true;
      }),
    )
    .toBe(true);
  const offset = () =>
    page.evaluate(() => (window as never as { scrolled: Element }).scrolled.scrollTop);
  await expect.poll(offset).toBeGreaterThan(0);
  return offset;
}

test("A tap on the top bar's empty space scrolls a layer to the top", async ({ page }) => {
  test.skip(!isPhone(page), "The bar's tap is for phones");
  await open(page, "/settings/studio");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  const offset = await scrollDown(page);
  await page.touchscreen.tap(200, 28);
  await expect.poll(offset).toBe(0);
});

test("A tap on the active tab scrolls the page to the top", async ({ page, request }) => {
  test.skip(!isPhone(page), "The tab's tap is for phones");
  const id = await chatRuns(
    request,
    unique("Scrolled chat"),
    ["One", "Two", "Three", "Four"].map(unique),
  );
  await open(page, `/chat/${id}`);
  const offset = await scrollDown(page);
  await page.getByRole("tab", { name: "Chat", exact: true }).tap();
  await expect.poll(offset).toBe(0);
});

test.describe("On iOS", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  });
  test.fixme("iOS's status-bar tap scrolls the page to the top", async ({ page, request }) => {
    test.skip(!isPhone(page), "The status bar is a phone's");
    const id = await chatRuns(
      request,
      unique("Status tap chat"),
      ["One", "Two", "Three", "Four"].map(unique),
    );
    await open(page, `/chat/${id}`);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(1);
    const offset = await scrollDown(page);
    // The status-bar tap scrolls the parked document to its top.
    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(offset).toBe(0);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(1);
  });
});
