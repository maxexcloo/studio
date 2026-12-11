import { expect, isPhone, open, test } from "../fixtures";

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
