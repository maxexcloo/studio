import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";

// Pausing or clearing the queue would reach every spec on the shared account, so these read the
// seeded failure and leave it in place. Another spec's `fixture:fail` can list above it for a moment,
// so they read the last, oldest, failure.

/** Opens the header's Queue popover. */
async function openActivity(page: Page) {
  // WebKit's phone load can be interrupted by the app's own reload to the same address.
  await expect(() => open(page, "/images")).toPass();
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const queue = page.getByRole("dialog", { name: /^Activity/ });
  await expect(queue).toBeVisible();
  return queue;
}

test("The queue lists a failure plainly without leaking raw errors", async ({ page }) => {
  await open(page, "/images");
  await expect(page.getByRole("button", { name: "Activity", exact: true })).toHaveAttribute(
    "title",
    /1 Failed/,
  );
  const queue = await openActivity(page);
  const failure = queue
    .getByRole("list", { name: "Jobs", exact: true })
    .getByRole("button", { name: /^fixture:fail/ })
    .last();
  await expect(failure).toBeVisible();
  await expect(
    queue.getByText("The generator refused this run — check its settings").last(),
  ).toBeVisible();
  await expect(queue.getByText(/fixture image generation failed/)).toHaveCount(0);
  await failure.click();
  await expect(queue.getByText(/fixture image generation failed/)).toHaveCount(0);
  await expect(queue.getByRole("button", { name: "Clear Failed", exact: true })).toBeVisible();
  await queue.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Clear Failed", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: /^GPU Use/ })).toHaveCount(0);
});

test("Clearing a failed job takes it out of the queue @shared", async ({ request }) => {
  const { id } = await generate(request, { prompt: "fixture:fail" }, "failed");
  await request.delete(`/api/jobs/${id}`);
  const listed = await (await request.get("/api/jobs?status=failed&limit=100")).json();
  expect((listed.items ?? []).map((j: { id: number }) => j.id)).not.toContain(id);
});

test("A queue row expands to its details, stays open as a job lists above it, and collapses @shared", async ({
  page,
  request,
}) => {
  const queue = await openActivity(page);
  // Rows by job id, so other specs' failures listing or leaving can't swap them.
  const row = (job: string | number) =>
    queue.locator(`[data-activity-job="${job}"]`).getByRole("button", { name: /^fixture:fail/ });
  const oldest = await queue
    .getByRole("button", { name: /^fixture:fail/ })
    .last()
    .evaluate((el) => el.closest("[data-activity-job]")!.getAttribute("data-activity-job")!);
  const failure = row(oldest);
  await failure.click();
  await expect(failure).toHaveAttribute("aria-expanded", "true");
  const { id } = await generate(request, { prompt: "fixture:fail" }, "failed");
  await expect(row(id)).toBeVisible();
  await expect(failure).toHaveAttribute("aria-expanded", "true");
  await failure.click();
  await expect(failure).toHaveAttribute("aria-expanded", "false");
  await request.delete(`/api/jobs/${id}`);
});

test.describe(() => {
  // Routes reach the event stream only past the service worker.
  test.use({ serviceWorkers: "block" });

  test("Status says it is reconnecting while the event stream is down @shared", async ({
    page,
  }) => {
    await page.route(/\/api\/events(\?|$)/, (route) => route.abort());
    const queue = await openActivity(page);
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
      title: "Harbour at dusk",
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
    // Held back, the event stream can't list other specs' jobs among these.
    await page.route(/\/api\/events(\?|$)/, () => {});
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
          heldModels: [],
          paused: false,
          queued: 2,
          running: 0,
        },
      }),
    );
    const queue = await openActivity(page);
    // A run counts the jobs the list has shown, so it starts at none done, and names its one model.
    await expect(queue.getByText(/2 Images · Fixture Image$/)).toBeVisible();
    await expect(queue.getByText(/^0 of 2 Done$/)).toBeVisible();
    await expect(queue.getByText(/Loading Krea 2/)).toBeVisible();
    // Jobs without a place in line yet run oldest first.
    await expect(queue.getByRole("button", { name: /^Image 1.*#1 in Line/ })).toBeVisible();
    await queue.getByRole("button", { name: /^Image 1/ }).click();
    await expect(queue.getByText("Negative: blurry", { exact: true })).toBeVisible();
    await expect(queue.getByText(/ink-wash \(0\.8\)/)).toBeVisible();
    await expect(queue.getByRole("img", { name: "Reference 1", exact: true })).toBeVisible();
  });

  test("A run says what it is and its jobs what tells them apart @shared", async ({ page }) => {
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
      title: `Job ${id}`,
      requestSummary: {},
      provider: "radiance",
      results: null,
      retryable: true,
      status: "queued",
      updatedAt: id,
    });
    // Held back, the event stream can't list other specs' jobs among these.
    await page.route(/\/api\/events(\?|$)/, () => {});
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({
        json: {
          items: [job(1, "dream", 1), job(2, "dream", 1), job(3, "composer", 3)],
        },
      }),
    );
    const queue = await openActivity(page);
    // A run's heading names it (without repeating Dream under the Dream bucket) and its rows read what each makes.
    await expect(queue.getByText(/^Harbour · 2 Images · Fixture Image$/)).toBeVisible();
    await expect(queue.getByText(/^0 of 2 Done$/)).toBeVisible();
    await expect(queue.getByRole("button", { name: /^Job 2/ })).toBeVisible();
    await expect(queue.getByRole("button", { name: /^Job 3/ })).toBeVisible();
    // A job of its own says who asked for it on its detail line.
    await expect(queue.getByRole("button", { name: /^Job 3/ })).toContainText("Composer");
  });
  test("Activity lists what runs, then what waits in the server's line, and a waiting row moves among its kind @shared", async ({
    page,
  }) => {
    const job = (id: number, status: string, line = 0, kind = "image") => ({
      createdAt: id,
      groupId: id,
      id,
      kind,
      line,
      model: "fixture-image",
      origin: "composer",
      progress: 0,
      prompt: `Job ${id}`,
      title: `Job ${id}`,
      provider: "radiance",
      results: null,
      retryable: true,
      status,
      updatedAt: id,
    });
    await page.route(/\/api\/events(\?|$)/, () => {});
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({
        json: {
          items: [
            job(1, "failed"),
            job(2, "queued", 3),
            job(3, "queued", 1),
            job(5, "queued", 2, "video"),
            job(4, "running"),
          ],
        },
      }),
    );
    const moved: unknown[] = [];
    await page.route("**/api/queue/position", (route) => {
      moved.push(route.request().postDataJSON());
      return route.fulfill({ json: [] });
    });
    const queue = await openActivity(page);
    const sections = queue.getByRole("heading", { name: /^(Running|Waiting|Failed)$/ });
    await expect(sections).toHaveText(["Running", "Waiting", "Failed"]);
    const rows = queue.getByRole("button").filter({ hasText: /Job \d/ });
    await expect(rows).toHaveText([/Job 4/, /Job 3/, /Job 2/, /Job 5/, /Job 1/]);
    // The video, first among videos, stays there; the second image goes ahead of the first, past the video between them.
    await queue.getByRole("button", { name: "Reorder" }).nth(2).focus();
    await page.keyboard.press("ArrowUp");
    await queue.getByRole("button", { name: "Reorder" }).nth(1).focus();
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => moved).toEqual([{ ids: [2], position: 0 }]);
  });

  test("Waiting separates Images, Videos and Dream and lets groups, sets and jobs move by clicking @shared", async ({
    page,
  }) => {
    const job = (
      id: number,
      groupId: number,
      line: number,
      kind = "image",
      origin = "composer",
    ) => ({
      createdAt: id,
      groupId,
      id,
      kind,
      line,
      model: kind === "video" ? "fixture-video" : "fixture-image",
      origin,
      progress: 0,
      prompt: `Job ${id}`,
      title: `Job ${id}`,
      provider: "radiance",
      results: null,
      retryable: true,
      status: "queued",
      updatedAt: id,
    });
    await page.route(/\/api\/events(\?|$)/, () => {});
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({
        json: {
          items: [
            job(10, 100, 1, "image"),
            job(11, 100, 2, "image"),
            job(20, 200, 3, "video"),
            job(30, 300, 4, "image", "dream"),
          ],
        },
      }),
    );
    const moves: unknown[] = [];
    await page.route("**/api/queue/position", (route) => {
      moves.push(route.request().postDataJSON());
      return route.fulfill({ json: [] });
    });
    const queue = await openActivity(page);
    await expect(queue.getByText(/^Images\s*2$/)).toBeVisible();
    await expect(queue.getByText(/^Videos\s*1$/)).toBeVisible();
    await expect(queue.getByText(/^Dream\s*1$/)).toBeVisible();
    // Moving the Videos group up places its waiting job ahead of Images.
    await queue.getByRole("button", { name: "Move Videos Up", exact: true }).click();
    await expect.poll(() => moves.at(-1)).toEqual({ ids: [20], position: 0 });
    // Inside the 2-image set, moving the second image up reorders it ahead of the first.
    await queue.getByRole("button", { name: "Move Job Up", exact: true }).nth(1).click();
    await expect.poll(() => moves.at(-1)).toEqual({ ids: [11], position: 0 });
  });
  test("Stop All asks first and stops Dream's work too @shared", async ({ page }) => {
    const job = (id: number, origin: string) => ({
      createdAt: id,
      groupId: id,
      id,
      kind: "image",
      model: "fixture-image",
      origin,
      progress: 0,
      prompt: `Job ${id}`,
      title: `Job ${id}`,
      provider: "radiance",
      results: null,
      retryable: true,
      status: "queued",
      updatedAt: id,
    });
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({ json: { items: [job(1, "dream"), job(2, "composer")] } }),
    );
    let stopped = false;
    await page.route("**/api/queue/cancel", (route) => {
      stopped = true;
      return route.fulfill({ json: [] });
    });
    const queue = await openActivity(page);
    await queue.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Stop All" }).click();
    const confirm = page.getByRole("dialog", { name: "Stop All Generations" });
    await expect(confirm.getByText(/including Dream's/)).toBeVisible();
    await confirm.getByRole("button", { name: "Stop All", exact: true }).click();
    await expect.poll(() => stopped).toBe(true);
  });

  test("A run whose model refused its first jobs offers another model @shared", async ({
    page,
  }) => {
    const job = (id: number, status: string) => ({
      action: "",
      createdAt: id,
      error: status === "failed" ? "This model doesn't take that step count" : "",
      groupId: 70,
      id,
      kind: "image",
      model: "fixture-image",
      origin: "composer",
      progress: 0,
      title: "Harbour at dusk",
      provider: "radiance",
      results: null,
      retryable: true,
      status,
      updatedAt: id,
    });
    await page.route(/\/api\/events(\?|$)/, () => {});
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({
        json: { items: [job(71, "failed"), job(72, "failed"), job(73, "queued")] },
      }),
    );
    await page.route("**/api/queue", (route) =>
      route.fulfill({
        json: {
          done: {},
          failed: 2,
          held: false,
          heldGroups: [],
          heldModels: [
            { error: "This model doesn't take that step count", group: 70, model: "fixture-image" },
          ],
          paused: false,
          queued: 1,
          running: 0,
        },
      }),
    );
    let asked: unknown;
    await page.route("**/api/queue/groups/70/retry-held", (route) => {
      asked = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: [] });
    });
    const queue = await openActivity(page);
    await expect(
      queue.getByText(
        "Fixture Image failed twice, so the rest wait. This model doesn't take that step count.",
      ),
    ).toBeVisible();
    await queue.getByRole("button", { name: "Switch Model" }).click();
    await expect.poll(() => asked).toEqual({ switch: true });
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
              heldModels: [],
              paused: false,
              queued: 0,
              running: 0,
            },
          })
        : route.fallback(),
    );
    const queue = await openActivity(page);
    await expect(queue.getByText("Paused by an administrator.")).toBeVisible();
  });

  test("On a phone a waiting name shows whole, moves from its menu and, held, gives no time", async ({
    page,
  }) => {
    test.skip(!isPhone(page), "a computer keeps the arrows beside the name");
    const name = "Lighthouse Above a Cove";
    const job = (id: number, title: string) => ({
      createdAt: id,
      groupId: id,
      id,
      kind: "image",
      line: id,
      model: "fixture-image",
      origin: "composer",
      progress: 0,
      prompt: title,
      title,
      provider: "radiance",
      results: null,
      retryable: true,
      status: "queued",
      updatedAt: id,
    });
    await page.route(/\/api\/events(\?|$)/, () => {});
    await page.route("**/api/jobs?*", (route) =>
      route.fulfill({ json: { items: [job(1, "Harbour at Dusk"), job(2, name)] } }),
    );
    await page.route("**/api/models/times", (route) =>
      route.fulfill({ json: { "fixture-image": 4300 } }),
    );
    await page.route("**/api/queue", (route) =>
      route.fulfill({
        json: {
          done: null,
          failed: 0,
          held: true,
          heldGroups: [],
          heldModels: [],
          paused: false,
          queued: 2,
          running: 0,
        },
      }),
    );
    await page.route("**/api/services/status", async (route) => {
      const services: { id: string }[] = await (await route.fetch()).json();
      await route.fulfill({
        json: services.map((s) => ({ ...s, queued: s.id === "text" ? 0 : 2, running: 0 })),
      });
    });
    const moves: unknown[] = [];
    await page.route("**/api/queue/position", (route) => {
      moves.push(route.request().postDataJSON());
      return route.fulfill({ json: [] });
    });
    const queue = await openActivity(page);
    const title = queue.getByText(name, { exact: true });
    await expect(title).toBeVisible();
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(queue.getByText(/^Images · Paused/)).toBeVisible();
    await expect(queue.getByText(/Busy|Usually|Starts in/)).toHaveCount(0);
    await expect(queue.getByRole("button", { name: "Move Job Up", exact: true })).toHaveCount(0);
    await queue
      .locator('[data-activity-job="2"]')
      .getByRole("button", { name: `More for ${name}`, exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Move Up", exact: true }).click();
    await expect.poll(() => moves).toEqual([{ ids: [2], position: 0 }]);
  });
});

test("Generate on a phone says Sent before the composer closes", async ({ page }) => {
  test.skip(!isPhone(page), "desktop keeps the composer open");
  await open(page, "/images");
  const sheet = page.getByRole("dialog", { name: "Composer", exact: true });
  await page.getByRole("textbox", { name: "Prompt", exact: true }).first().click();
  await expect(sheet.getByRole("button", { name: /Fixture Image/ }).first()).toBeVisible();
  await sheet.getByRole("textbox", { name: "Prompt", exact: true }).fill(unique("A sent kite"));
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await sheet.locator("[data-send]").click();
  await expect(sheet.getByRole("button", { name: "Sent", exact: true })).toBeVisible();
  await expect(sheet).toHaveCount(0);
});

test("A waiting row shows its whole reason, not its model again", async ({ page }) => {
  const reason = "Waiting for Fixture Video Long Name to finish";
  await page.route("**/api/jobs?*", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            action: "",
            createdAt: 95,
            groupId: 95,
            id: 95,
            kind: "image",
            model: "fixture-image",
            origin: "composer",
            progress: 0,
            prompt: "Harbour at dusk",
            title: "Harbour at dusk",
            provider: "radiance",
            results: null,
            retryable: true,
            status: "queued",
            updatedAt: 95,
            waiting: reason,
          },
        ],
      },
    }),
  );
  const queue = await openActivity(page);
  const line = queue.getByText(reason);
  await expect(line).toBeVisible();
  // Wrapped onto a second line where it doesn't fit, never cut short with an ellipsis.
  expect(
    await line.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);
});

test("A run sharing GPUs in two ways says which on each of its jobs @shared", async ({ page }) => {
  const job = (id: number, speed: string) => ({
    createdAt: 96,
    groupId: 96,
    id,
    kind: "image",
    model: "fixture-image",
    origin: "composer",
    progress: 0,
    prompt: "Harbour at dusk",
    title: "Harbour at dusk",
    provider: "radiance",
    results: null,
    retryable: true,
    speed,
    status: "queued",
    updatedAt: 96,
  });
  await page.route("**/api/jobs?*", (route) =>
    route.fulfill({ json: { items: [job(96, "full-speed"), job(97, "side-by-side")] } }),
  );
  const queue = await openActivity(page);
  await expect(queue.locator('[data-activity-job="96"]')).toContainText("Full Speed");
  await expect(queue.locator('[data-activity-job="97"]')).toContainText("Side by Side");
  await expect(queue.getByText("Full Speed")).toHaveCount(1);
});

test("A download shows its name, speed and time left, Reconnecting, and a refused file's page", async ({
  page,
}) => {
  const download = (name: string, more: object) => ({
    id: name,
    url: `https://huggingface.co/org/repo/resolve/main/${name}`,
    directory: "loras",
    name,
    path: `/loras/${name}`,
    state: "downloading",
    received: 800e6,
    total: 2000e6,
    verified: false,
    started: 1,
    ...more,
  });
  // Downloads come from studio-agent, which these tests run without.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/downloads", (route) =>
    route.fulfill({
      json: {
        downloads: [
          download("harbour-ink.safetensors", { rate: 10e6 }),
          download("harbour-fog.safetensors", { reconnecting: true, title: "Harbour Fog" }),
          download("harbour-gated.safetensors", {
            state: "failed",
            error: "the source refused access",
            page: "https://huggingface.co/org/repo",
          }),
        ],
      },
    }),
  );
  const queue = await openActivity(page);
  await expect(
    queue.getByText("800.0 MB of 2.0 GB · 10.0 MB/s · About 2 min Left · LoRAs", { exact: true }),
  ).toBeVisible();
  await expect(queue.getByText("harbour-ink", { exact: true })).toBeVisible();
  await expect(queue.getByText("Reconnecting", { exact: true })).toBeVisible();
  // A download goes by what its source or Library record calls it, once known.
  await expect(queue.getByText("Harbour Fog", { exact: true })).toBeVisible();
  await expect(queue.getByRole("link", { name: "Open Source Page", exact: true })).toHaveAttribute(
    "href",
    "https://huggingface.co/org/repo",
  );
});
