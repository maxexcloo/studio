import { expect, isPhone, open, test } from "./fixtures";

test.use({
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 StudioApp/1.0",
});

test("Administration fills the native app, without the web app around it", async ({ page }) => {
  await open(page, "/administration/models");
  const layer = page.getByRole("dialog");
  await expect(layer).toBeVisible();
  const box = (await layer.boundingBox())!;
  expect([box.x, box.y, box.width]).toEqual([0, 0, page.viewportSize()!.width]);
  await expect(layer.getByRole("button", { name: "Close", exact: true })).toHaveCount(0);
  if (!isPhone(page)) await expect(layer.getByRole("link", { name: "LoRAs" })).toBeVisible();
  // The web app's own header, whether hidden beneath or not.
  await expect(page.locator("[data-shell] header")).toHaveCount(0);
});
