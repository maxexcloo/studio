import type { Page } from "@playwright/test";

import { expect, isPhone, open, ownAppearance, settled, test } from "./fixtures";

const routes = [
  "/images",
  "/create",
  "/dream",
  "/iterate",
  "/administration/loras",
  "/administration/models",
  "/administration/templates",
  "/settings/account",
  "/settings/appearance",
  "/administration/plugins",
  "/settings/models",
];

/**
 * What shows and sticks out sideways: scrollers other than the viewer's thumbnail strip and a post's
 * paged media, and anything past the screen's edge that no clipping ancestor holds.
 */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const root = (e: Element | null) =>
      !e || e === document.documentElement || e === document.body || e.id === "root";
    const out: string[] = [];
    // What no element's box shows, such as a touch target reaching past the edge.
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth) out.push(`the document is ${doc.scrollWidth} wide`);
    for (const e of document.querySelectorAll("*")) {
      const box = e.getBoundingClientRect();
      // Pages left stay mounted, hidden.
      if (!box.width || !e.checkVisibility({ visibilityProperty: true })) continue;
      if (e.closest("[data-strip], [data-paging]")) continue;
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
    if (name) await ownAppearance(page, look);
    await page.setViewportSize({ width, height: 800 });
    for (const route of [...routes, `/images/${seeded.media[0]}`]) {
      await open(page, route);
      await expect(page.locator("button:visible").first()).toBeVisible();
      await settled(page);
      expect(await sideways(page), route).toEqual([]);
    }
  });

  test(`Nothing scrolls sideways in Browse on a ${width}px phone${name}`, async ({ page }) => {
    test.skip(!isPhone(page), "Phones only");
    if (name) await ownAppearance(page, look);
    await page.setViewportSize({ width, height: 800 });
    for (const [source, item] of [
      ["civitai", "[data-tile]"],
      ["reddit", "[data-post]"],
    ] as const) {
      await open(page, `/images?${source}`);
      await expect(page.locator(item).first()).toBeVisible();
      expect(await sideways(page), source).toEqual([]);
    }
  });
}

test("The pickers fit a 360px phone without scrolling sideways", async ({ page }) => {
  test.skip(!isPhone(page), "Phones only");
  await page.setViewportSize({ width: 360, height: 800 });
  for (const [route, button] of [
    ["/create", "References"],
    ["/chat/new", "Attach Files"],
  ] as const) {
    await open(page, route);
    await page.getByRole("button", { name: button, exact: true }).click();
    const picker = page.getByRole("dialog", { name: button, exact: true });
    await expect(picker.getByRole("button", { name: "Filters", exact: true })).toBeVisible();
    await settled(page);
    expect(await sideways(page), button).toEqual([]);
  }
});
