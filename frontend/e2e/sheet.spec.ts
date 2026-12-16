import { expect, isPhone, open, test } from "./fixtures";
import { closeFilters, openFilters } from "./helpers";

test.beforeEach(async ({ page }) => {
  test.skip(!isPhone(page), "Bottom sheets are a phone layout");
  await open(page, "/images");
});

test("A phone sheet closes on a tap outside it", async ({ page }) => {
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  const queue = page.getByRole("dialog", { name: /^Queue/ });
  await expect(queue).toBeVisible();
  await page.touchscreen.tap(195, 40);
  await expect(queue).toBeHidden();
});

// Flaky on phones: scrollTop moves after the sheet opens (failed on unrelated PRs #2825 and #2827).
test.fixme("A sheet opens and closes over the gallery where it was scrolled", async ({ page }) => {
  // Short enough that the gallery scrolls; selecting keeps the toolbar, and so Filters, in view.
  await page.setViewportSize({ width: 390, height: 320 });
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const scrollTop = (to?: number) =>
    page
      .locator('[role="button"][data-id]')
      .first()
      .evaluate((el, to) => {
        let s = el.parentElement!;
        while (getComputedStyle(s).overflowY !== "auto") s = s.parentElement!;
        if (to !== undefined) s.scrollTop = to;
        return s.scrollTop;
      }, to);
  const at = await scrollTop(10_000);
  expect(at).toBeGreaterThan(0);
  const filters = await openFilters(page);
  expect(await scrollTop()).toBe(at);
  await closeFilters(filters);
  expect(await scrollTop()).toBe(at);
});

test("A dialog taller than the window scrolls to its last control", async ({ page }) => {
  test.skip(isPhone(page), "Phones show it as a bottom sheet");
  await page.setViewportSize({ width: 1440, height: 560 });
  await open(page, "/dream");
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Dream Settings…", exact: true }).click();
  const last = page
    .getByRole("dialog", { name: "Dream Settings", exact: true })
    .getByText("New Ideas", { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
});
