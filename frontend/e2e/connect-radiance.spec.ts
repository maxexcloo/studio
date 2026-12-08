import { expect, test } from "./fixtures";

test("Connect to Radiance starts from the address that answered and shows one that doesn't @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        connectRadiance: true,
        radianceUrl: "http://radiance:8000",
      },
    });
  });
  await page.route("**/api/admin/settings/radiance.url", (route) =>
    route.fulfill({
      status: 400,
      json: { error: "No Radiance at http://nowhere.invalid:8000" },
    }),
  );
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "Connect to Radiance", exact: true });
  const address = dialog.getByRole("textbox", { name: "Radiance Address" });
  await expect(address).toHaveValue("http://radiance:8000");
  await address.fill("http://nowhere.invalid:8000");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(dialog.getByText("No Radiance at http://nowhere.invalid:8000")).toBeVisible();
});
