import { expect, test } from "./fixtures";
import { showCard } from "./helpers-dream";

// Dream's cards come from a route: the fake Radiance makes none.
test.use({ serviceWorkers: "block" });

test("Dream's Details show why the card was made, then the result's details as the viewer does @shared", async ({
  page,
  request,
}) => {
  await showCard(page, request, "image");
  await page.getByRole("button", { name: "Details" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Details" });
  const titles = sheet.getByRole("heading");
  await expect(titles.filter({ hasText: "Why Dream Made This" })).toBeVisible();
  await expect(titles.filter({ hasText: "File" })).toBeVisible();
  const order = await titles.allTextContents();
  expect(order.indexOf("Why Dream Made This")).toBeLessThan(order.indexOf("File"));
});
