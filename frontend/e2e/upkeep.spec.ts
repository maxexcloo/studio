import { expect, isPhone, open, test } from "./fixtures";

test("Upkeep's Preview says what it found on its own row @shared", async ({ page }) => {
  await open(page, "/administration/upkeep");
  const preview = page.getByRole("button", { name: "Run Preview", exact: true });
  await preview.click();
  await expect(page.getByText(/^Would map \d+ · \d+ left orphaned$/)).toBeVisible();
  await expect(preview).toBeInViewport();
});

test("A run that fails says so: in desktop's corner, in a phone's header", async ({ page }) => {
  await page.route("**/api/plugins/library/normalise", (route) =>
    route.fulfill({ status: 500, json: { error: "Couldn't read the catalogue." } }),
  );
  await open(page, "/administration/upkeep");
  await page.getByRole("button", { name: "Run Preview", exact: true }).click();
  const notice = page.getByRole("status").filter({ hasText: "Couldn't read the catalogue." });
  await expect(notice).toBeVisible();
  await expect(page.locator("[data-kb-top-layer]").getByRole("status")).toHaveCount(
    isPhone(page) ? 0 : 1,
  );
  // Dismissed, it leaves Settings open under it.
  await notice.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(notice).toBeHidden();
  await expect(page.getByRole("button", { name: "Run Preview", exact: true })).toBeVisible();
});
