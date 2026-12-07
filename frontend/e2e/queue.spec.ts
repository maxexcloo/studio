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

  // A run caught part way, which the fake Radiance finishes too quickly to catch.
  test("A run row counts what is done and a job shows what it asked for @shared", async ({
    page,
  }) => {
    const job = (id: number, status: string, requestSummary = {}) => ({
      action: "",
      createdAt: id,
      groupId: 90,
      id,
      kind: "image",
      model: "fixture-image",
      origin: "composer",
      progress: 0,
      prompt: "Harbour at dusk",
      queuePosition: 0,
      requestSummary,
      resultIds: null,
      retryable: true,
      status,
      updatedAt: id,
    });
    const asked = { loras: ["ink-wash:0.8"], negativePrompt: "blurry", references: [1] };
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({ json: { items: [job(92, "queued"), job(91, "queued", asked)] } }),
    );
    await page.route("**/api/queue", (route) =>
      route.fulfill({
        json: {
          done: { 90: 2 },
          failed: 0,
          held: false,
          heldGroups: [],
          paused: false,
          queued: 2,
          running: 0,
        },
      }),
    );
    await page.goto("/images");
    const queue = await openQueue(page);
    const run = queue.getByRole("button", { name: /^Harbour at dusk/ }).first();
    await expect(run).toContainText("2 of 4 Done");
    await run.click();
    const first = queue.getByRole("button", { name: /^Harbour at dusk/ }).nth(1);
    await first.click();
    await expect(queue.getByText("Negative: blurry", { exact: true })).toBeVisible();
    await expect(queue.getByText(/ink-wash 0\.8/)).toBeVisible();
    await expect(queue.getByRole("img", { name: "Reference 1", exact: true })).toBeVisible();
  });
});
