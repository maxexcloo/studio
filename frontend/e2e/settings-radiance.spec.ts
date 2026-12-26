import { expect, open, test } from "./fixtures";

test("Monitoring › Radiance shows /history telemetry & /admin/radiance/ proxies Radiance @shared", async ({
  page,
}) => {
  await open(page, "/administration/radiance");
  const card = page.locator("section", {
    has: page.getByRole("heading", { name: "Card 0 · Fixture Accelerator", exact: true }),
  });
  await expect(card).toBeVisible();
  await expect(card.getByText("Busy", { exact: true })).toBeVisible();
  await expect(card.getByText("Power", { exact: true })).toBeVisible();
  await expect(card.getByText("Temperature", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toHaveAttribute(
    "href",
    "/admin/radiance/",
  );

  await open(page, "/administration/connections");
  await expect(
    page.getByRole("link", { name: "Open Radiance Dashboard", exact: true }),
  ).toHaveAttribute("href", "/admin/radiance/");

  const response = await page.goto("/admin/radiance/");
  expect(response?.status()).toBe(200);
  await expect(page.getByText("Radiance Dashboard", { exact: true })).toBeVisible();
});
