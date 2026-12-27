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

test("The radiance.yaml editor opens on the file as it is now, not a copy read earlier @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/fleet", (route) =>
    route.fulfill({ json: { version: "v1", models: [], stale: false } }),
  );
  let reads = 0;
  await page.route("**/api/library/fleet/config", (route) => {
    reads += 1;
    return route.fulfill({ json: { version: `v${reads}`, text: `models: {} # read ${reads}\n` } });
  });
  await open(page, "/administration/radiance");
  const dialog = page.getByRole("dialog", { name: "radiance.yaml", exact: true });
  for (const read of [1, 2]) {
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit radiance.yaml…", exact: true }).click();
    await expect(dialog.getByRole("textbox", { name: "Radiance Config", exact: true })).toHaveValue(
      `models: {} # read ${read}\n`,
    );
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
  }
});
