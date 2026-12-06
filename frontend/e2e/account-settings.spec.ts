import { expect, isPhone, test } from "./fixtures";

test("Settings › Account keeps each empty list on its own line", async ({ page }) => {
  await page.goto("/images");
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: /^Settings/ });
  const empty = settings.getByText("No devices get notifications.", { exact: true });
  const next = settings.getByText("Notifications", { exact: true });
  await expect(empty).toBeVisible();
  const [line, heading] = [await empty.boundingBox(), await next.boundingBox()];
  expect(line!.y + line!.height).toBeLessThanOrEqual(heading!.y);
  if (!isPhone(page))
    await expect(settings.getByRole("link", { name: "About", exact: true })).toBeInViewport({
      ratio: 1,
    });
});
