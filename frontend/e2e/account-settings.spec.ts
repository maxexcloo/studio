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

test.describe(() => {
  // Routes reach the device list only past the service worker.
  test.use({ serviceWorkers: "block" });

  test("Notification events wait for a device and say why", async ({ page }) => {
    await page.goto("/settings#account");
    const settings = page.getByRole("dialog", { name: /^Settings/ });
    const finished = settings.getByRole("switch", { name: "Generation Finished", exact: true });
    await expect(finished).toBeDisabled();
    await expect(finished).toHaveAccessibleDescription(
      "These apply once a device gets notifications.",
    );

    await page.route("**/api/push/subscriptions", (route) =>
      route.fulfill({
        json: { devices: [{ id: "1", label: "Safari on iPhone", subscribedAt: Date.now() }] },
      }),
    );
    await page.reload();
    await expect(finished).toBeEnabled();
    await expect(finished).toBeChecked();
    await expect(
      settings.getByRole("switch", { name: "Generation Failed", exact: true }),
    ).toBeChecked();
  });
});
