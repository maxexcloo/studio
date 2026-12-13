import type { Page } from "@playwright/test";

import { expect, isPhone, open, test } from "./fixtures";

const routes = [
  "/images",
  "/create",
  "/dream",
  "/queue",
  "/library/loras",
  "/library/models",
  "/library/people",
  "/library/prompts",
  "/settings/account",
  "/settings/configuration",
  "/settings/defaults",
];

/** What sticks out sideways: scrollers other than the pager's swipe, and anything past the screen's edge that no clipping ancestor holds. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const root = (e: Element | null) =>
      !e || e === document.documentElement || e === document.body || e.id === "root";
    const out: string[] = [];
    for (const e of document.querySelectorAll("*")) {
      const box = e.getBoundingClientRect();
      if (!box.width || e.closest(".snap-x")) continue;
      const name = `${e.tagName.toLowerCase()}.${String(e.getAttribute("class")).slice(0, 50)}`;
      if (/auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth)
        out.push(`${name} scrolls`);
      else if (box.right > innerWidth + 1 || box.left < -1) {
        let held = false;
        for (let p = e.parentElement; p && !root(p); p = p.parentElement)
          held ||= getComputedStyle(p).overflowX !== "visible";
        if (!held) out.push(`${name} reaches ${Math.round(box.right)}`);
      }
    }
    return out;
  });

for (const width of [320, 390]) {
  test(`Nothing scrolls sideways on a ${width}px phone`, async ({ page, seeded }) => {
    test.skip(!isPhone(page), "Phones only");
    await page.setViewportSize({ width, height: 800 });
    for (const route of [...routes, `/images/${seeded.media[0]}`]) {
      await open(page, route);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator("main, [role=dialog], [role=region]").first()).toBeVisible();
      expect(await sideways(page), route).toEqual([]);
    }
  });
}
