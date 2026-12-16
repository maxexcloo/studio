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

test("A sheet opens and closes over the gallery where it was scrolled", async ({ page }) => {
  // Short enough that the gallery scrolls; selecting keeps the toolbar, and so Filters, in view.
  await page.setViewportSize({ width: 390, height: 320 });
  await page.getByRole("button", { name: "Select", exact: true }).click();
  // The gallery scrolls with the window.
  const scrollY = () => page.evaluate(() => window.scrollY);
  const at = await page.evaluate(() => (window.scrollTo(0, 10_000), window.scrollY));
  expect(at).toBeGreaterThan(0);
  const filters = await openFilters(page);
  expect(await scrollY()).toBe(at);
  await closeFilters(filters);
  expect(await scrollY()).toBe(at);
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
