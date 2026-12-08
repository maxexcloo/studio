import { expect, test } from "./fixtures";

// Before the first animation frame, as on a cold start in a page iOS has not yet shown, the
// gallery's first screen still loads its pictures.
test("A cold start loads the first screen's pictures before any animation frame", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.requestAnimationFrame = () => 0;
  });
  await page.goto("/images");
  const first = page.getByRole("button", { name: /^Open image: / }).first();
  await expect(first).toBeVisible();
  await expect(first.locator("img")).toHaveJSProperty("loading", "eager");
  await expect(first.locator("img")).toHaveJSProperty("complete", true);
});
