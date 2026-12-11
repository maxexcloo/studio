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

test("A phone sheet closes when its handle is dragged down", async ({ page }) => {
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  const queue = page.getByRole("dialog", { name: /^Queue/ });
  await expect(queue).toBeVisible();
  const box = (await queue.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 14);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + box.height, { steps: 8 });
  await page.mouse.up();
  await expect(queue).toBeHidden();
});
