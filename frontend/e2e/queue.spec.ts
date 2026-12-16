import type { Page } from "@playwright/test";

import { expect, generate, open, test } from "./fixtures";

// Pausing or clearing the queue would reach every spec on the shared account, so these read the
// seeded failure and leave it in place.

/** Opens the header's Queue popover. */
async function openQueue(page: Page) {
  // WebKit's phone load can be interrupted by the app's own reload to the same address.
  await expect(() => open(page, "/images")).toPass();
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  const queue = page.getByRole("dialog", { name: /^Queue/ });
  await expect(queue).toBeVisible();
  return queue;
}

test("The queue lists a failure with Radiance's reason", async ({ page }) => {
  await open(page, "/images");
  await expect(page.getByRole("button", { name: "Queue", exact: true })).toHaveAttribute(
    "title",
    /1 Failed/,
  );
  const queue = await openQueue(page);
  const failure = queue
    .getByRole("region", { name: "Failed", exact: true })
    .getByRole("button", { name: /^fixture:fail/ });
  await expect(failure).toBeVisible();
  await expect(queue.getByText(/fixture image generation failed/)).toBeVisible();
  await queue.getByRole("button", { name: "Queue Actions", exact: true }).click();
  await expect(page.getByText("Clear Failed", { exact: true })).toBeVisible();
});

test("Clearing a failed job takes it out of the queue @shared", async ({ request }) => {
  const { id } = await generate(request, { prompt: "fixture:fail" }, "failed");
  await request.delete(`/api/jobs/${id}`);
  const listed = await (await request.get("/api/jobs?status=failed&limit=100")).json();
  expect((listed.items ?? []).map((j: { id: number }) => j.id)).not.toContain(id);
});

test("A queue row expands to its details and collapses again @shared", async ({ page }) => {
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
    const queue = await openQueue(page);
    await expect(queue.getByText("Reconnecting…", { exact: true })).toBeVisible();
  });

  // A run caught part way, which the fake Radiance finishes too quickly to catch.
  test("A run row counts its jobs and a job shows what it asked for @shared", async ({ page }) => {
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
      provider: "radiance",
      results: null,
      retryable: true,
      status,
      updatedAt: id,
    });
    const asked = {
      loras: ["ink-wash:0.8"],
      negativePrompt: "blurry",
      references: [1],
    };
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({
        json: {
          items: [{ ...job(92, "queued"), waiting: "Loading Krea 2" }, job(91, "queued", asked)],
        },
      }),
    );
    await page.route("**/api/queue", (route) =>
      route.fulfill({
        json: {
          done: {},
          failed: 0,
          held: false,
          heldGroups: [],
          paused: false,
          queued: 2,
          running: 0,
        },
      }),
    );
    const queue = await openQueue(page);
    // A run counts the jobs the list has shown, so it starts at none done.
    await expect(queue.getByText("0 of 2 Done")).toBeVisible();
    await expect(queue.getByText(/Loading Krea 2/)).toBeVisible();
    await expect(queue.getByRole("button", { name: /^Harbour at dusk, #1 in Line/ })).toBeVisible();
    await queue
      .getByRole("button", { name: /^Harbour at dusk/ })
      .nth(1)
      .click();
    await expect(queue.getByText("Negative: blurry", { exact: true })).toBeVisible();
    await expect(queue.getByText(/ink-wash:0\.8/)).toBeVisible();
    await expect(queue.getByRole("img", { name: "Reference 1", exact: true })).toBeVisible();
  });

  test("Dream's runs take their prompt as title, apart from your own @shared", async ({ page }) => {
    const job = (id: number, origin: string, groupId: number) => ({
      action: "",
      createdAt: id,
      groupId,
      id,
      kind: "image",
      model: "fixture-image",
      origin,
      originDetail: "Harbour",
      progress: 0,
      prompt: `Job ${id}`,
      queuePosition: 0,
      requestSummary: {},
      provider: "radiance",
      results: null,
      retryable: true,
      status: "queued",
      updatedAt: id,
    });
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({
        json: {
          items: [job(1, "dream", 1), job(2, "dream", 1), job(3, "composer", 3)],
        },
      }),
    );
    const queue = await openQueue(page);
    // The run's heading and its first row both read the prompt.
    await expect(queue.getByText("Job 1", { exact: true })).toHaveCount(2);
    await expect(queue.getByText("0 of 2 Done · Dream · Harbour", { exact: true })).toBeVisible();
    await expect(queue.getByRole("button", { name: /^Job 3/ })).toBeVisible();
  });
  test("Stop All asks first and leaves Dream's work alone @shared", async ({ page }) => {
    const job = (id: number, origin: string) => ({
      createdAt: id,
      groupId: id,
      id,
      kind: "image",
      model: "fixture-image",
      origin,
      progress: 0,
      prompt: `Job ${id}`,
      queuePosition: 0,
      provider: "radiance",
      results: null,
      retryable: true,
      status: "queued",
      updatedAt: id,
    });
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({ json: { items: [job(1, "dream"), job(2, "composer")] } }),
    );
    let stopped: unknown;
    await page.route("**/api/queue/cancel", (route) => {
      stopped = route.request().postDataJSON();
      return route.fulfill({ json: [] });
    });
    const queue = await openQueue(page);
    await queue.getByRole("button", { name: "Queue Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Stop All" }).click();
    const confirm = page.getByRole("dialog", { name: "Stop All Generations" });
    await expect(confirm.getByText(/Dream's work waits for Dream's own pause/)).toBeVisible();
    await confirm.getByRole("button", { name: "Stop All", exact: true }).click();
    await expect.poll(() => stopped).toEqual({ ids: [2] });
  });

  test("An administrator's hold explains itself @shared", async ({ page }) => {
    await page.route("**/api/queue", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              done: null,
              failed: 0,
              held: true,
              heldGroups: [],
              paused: false,
              queued: 0,
              running: 0,
            },
          })
        : route.fallback(),
    );
    const queue = await openQueue(page);
    await expect(queue.getByText("An administrator has paused the queue.")).toBeVisible();
  });
});
