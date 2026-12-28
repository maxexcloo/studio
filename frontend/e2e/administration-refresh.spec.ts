import { expect, isPhone, open, test } from "./fixtures";
import { touchDrag } from "./helpers";

const read = (path: string) => (r: { url(): string }) => new URL(r.url()).pathname === path;

test("Pulling an Administration page down on a phone reads it again", async ({ page }) => {
  test.skip(!isPhone(page), "Pulling down is a touch screen's");
  await open(page, "/administration/workers");
  await expect(page.getByRole("heading", { name: "Services", exact: true })).toBeVisible();
  const again = page.waitForRequest(read("/api/admin/jobs"));
  await touchDrag(page, [180, 250], [180, 600]);
  await again;
  await expect(page).toHaveURL(/\/administration\/workers$/);
});

test("Usage reads again each time it is opened @shared", async ({ page }) => {
  await open(page, "/administration/usage");
  await expect(page.getByRole("table").first()).toBeVisible();
  const section = async (from: string, to: string) => {
    if (!isPhone(page)) return page.getByRole("link", { name: to, exact: true }).click();
    await page.getByRole("button", { name: from, exact: true }).click();
    await page.getByRole("menuitemradio", { name: to, exact: true }).click();
  };
  await section("Usage", "Workers");
  await expect(page.getByRole("heading", { name: "Services", exact: true })).toBeVisible();
  const again = page.waitForRequest(read("/api/usage-statistics"));
  await section("Workers", "Usage");
  await again;
});
