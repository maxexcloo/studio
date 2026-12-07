import { expect, openQueue, test } from "./fixtures";

// Pausing or clearing the queue would reach every spec on the shared account, so these read the
// seeded failure and leave it in place.

test("The queue lists a failure with Radiance's reason", async ({ page }) => {
  await page.goto("/images");
  await expect(
    page.getByRole("button", { name: "Open Status", exact: true }),
  ).toHaveAccessibleDescription(/1 Failed/);
  const queue = await openQueue(page);
  const failure = queue.getByRole("button", { name: /^fixture:fail/ });
  await expect(failure).toContainText("Failed");
  await expect(failure).toContainText("fixture image generation failed");
  await expect(queue.getByRole("button", { name: "Clear Failed", exact: true })).toBeVisible();
});

test("A queue row expands to its details and collapses again @shared", async ({ page }) => {
  await page.goto("/images");
  const queue = await openQueue(page);
  const failure = queue.getByRole("button", { name: /^fixture:fail/ });
  await failure.click();
  await expect(failure).toHaveAttribute("aria-expanded", "true");
  await failure.click();
  await expect(failure).toHaveAttribute("aria-expanded", "false");
});

test.describe(() => {
  // Routes reach the event stream only past the service worker.
  test.use({ serviceWorkers: "block" });

  test("Status says it is reconnecting while the event stream is down @shared", async ({
    page,
  }) => {
    await page.route("**/api/events", (route) => route.abort());
    await page.goto("/images");
    const queue = await openQueue(page);
    await expect(queue.getByText("Reconnecting…", { exact: true })).toBeVisible();
  });
});
