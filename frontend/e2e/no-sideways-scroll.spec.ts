import type { Page } from "@playwright/test";

import { expect, isPhone, open, settled, test } from "./fixtures";

const routes = [
  "/images",
  "/images?reddit",
  "/create",
  "/dream",
  "/queue",
  "/library/loras",
  "/library/models",
  "/library/prompts",
  "/library/templates",
  "/settings/account",
  "/settings/appearance",
  "/settings/configuration",
  "/settings/defaults",
];

/** What sticks out sideways: scrollers other than the viewer's thumbnail strip, and anything past the screen's edge that no clipping ancestor holds. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const root = (e: Element | null) =>
      !e || e === document.documentElement || e === document.body || e.id === "root";
    const out: string[] = [];
    for (const e of document.querySelectorAll("*")) {
      const box = e.getBoundingClientRect();
      if (!box.width || e.closest("[data-strip]")) continue;
      const name = `${e.tagName.toLowerCase()}.${String(e.getAttribute("class")).slice(0, 50)}`;
      if (/auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth)
        out.push(`${name} scrolls`);
      else if (box.right > innerWidth + 1 || box.left < -4) {
        let held = false;
        for (let p = e.parentElement; p && !root(p); p = p.parentElement)
          held ||= getComputedStyle(p).overflowX !== "visible";
        if (!held) out.push(`${name} reaches ${Math.round(box.right)}`);
      }
    }
    return out;
  });

for (const [width, look] of [
  [320, {}],
  [390, {}],
  [390, { density: "comfortable", size: "large" }],
] as const) {
  const name = "size" in look ? " at its largest" : "";
  test(`Nothing scrolls sideways on a ${width}px phone${name}`, async ({ page, seeded }) => {
    test.skip(!isPhone(page), "Phones only");
    if (name)
      await page.route("**/api/preferences", (route) =>
        route.fulfill({ json: { appearance: look } }),
      );
    await page.setViewportSize({ width, height: 800 });
    for (const route of [...routes, `/images/${seeded.media[0]}`]) {
      await open(page, route);
      await expect(page.locator("button:visible").first()).toBeVisible();
      // Reddit opens over the page once its own code loads.
      if (route.endsWith("?reddit"))
        await expect(page.locator("[data-post]").first()).toBeVisible();
      await settled(page);
      expect(await sideways(page), route).toEqual([]);
    }
  });
}
