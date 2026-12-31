import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { openActivity } from "./helpers";

// Pausing or clearing the queue would reach every spec on the shared account, so these read the
// seeded failure and leave it in place. Another spec's `fixture:fail` can list above it for a moment,
// so they read the last, oldest, failure.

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
  // The box names what they act on, so its header's icons say only what they do, A–Z.
  const header = queue
    .locator("[data-order]")
    .filter({ has: page.getByRole("heading", { name: /^Failed/ }) })
    .last();
  await expect(
    header.getByRole("button", { name: /^(Clear|Retry)( Failed)?$/ }).first(),
  ).toHaveAccessibleName("Clear");
  await expect(queue.getByRole("button", { name: /^(Clear|Retry) Failed$/ })).toHaveCount(0);
  // The whole queue's actions sit in the top bar, with no menu.
  await expect(queue.getByRole("button", { name: "Pause Generations", exact: true })).toBeVisible();
  await expect(queue.getByRole("button", { name: "Stop All", exact: true })).toBeVisible();
  await expect(queue.getByRole("button", { name: "More", exact: true })).toHaveCount(0);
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

  test("A press on Activity opens it though the preview in its button goes meanwhile", async ({
    page,
  }) => {
    const job = {
      action: "",
      createdAt: 91,
      groupId: 91,
      id: 91,
      kind: "image",
      model: "fixture-image",
      origin: "composer",
      progress: 50,
      prompt: "Harbour at dusk",
      title: "Harbour at dusk",
      requestSummary: {},
      provider: "radiance",
      results: null,
      retryable: true,
      status: "running",
      updatedAt: 91,
    };
    // A preview still loading holds up the page's load, so they start once the page is open. Each
    // connection brings the next step's, as a run does, until the button shows one.
    const opened = Promise.withResolvers<void>();
    let step = 0,
      shows = false;
    await page.route(/\/api\/events(\?|$)/, async (route) => {
      await opened.promise;
      if (shows) return;
      const partial = { index: 0, step: ++step, url: "/api/jobs/91/previews/0" };
      await route.fulfill({
        contentType: "text/event-stream",
        body: `event: job.partial\ndata: ${JSON.stringify(partial)}\n\n`,
      });
    });
    await page.route("**/api/jobs?*", (route) => route.fulfill({ json: { items: [job] } }));
    const gone = Promise.withResolvers<void>();
    await page.route("**/api/jobs/91/previews/*", async (route) => {
      await gone.promise;
      await route.fulfill({ status: 404 });
    });
    await open(page, "/images");
    opened.resolve();
    const button = page.getByRole("button", { name: "Activity", exact: true });
    const preview = button.locator("img");
    await expect(preview).toBeAttached();
    shows = true;
    await button.hover();
    await page.mouse.down();
    gone.resolve();
    await expect(preview).toHaveCount(0);
    await page.mouse.up();
    await expect(page.getByRole("dialog", { name: /^Activity/ })).toBeVisible();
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
    await expect(queue.getByText("Harbour at dusk · 2 Images", { exact: true })).toBeVisible();
    await expect(queue.getByText("0 of 2 Done · Fixture Image", { exact: true })).toBeVisible();
    await expect(queue.getByText(/Loading Krea 2/)).toBeVisible();
    // Jobs without a place in line yet run oldest first.
    await expect(queue.getByRole("button", { name: /^Image 1.*#1 in Line/ })).toBeVisible();
    await queue.getByRole("button", { name: /^Image 1/ }).click();
    await expect(queue.getByText("Negative: blurry", { exact: true })).toBeVisible();
    await expect(queue.getByText(/0\.8 ink-wash/)).toBeVisible();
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
    await expect(queue.getByText("Harbour · 2 Images", { exact: true })).toBeVisible();
    await expect(queue.getByText("0 of 2 Done · Fixture Image", { exact: true })).toBeVisible();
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
    const grip = (id: number) =>
      queue.locator(`[data-activity-job="${id}"]`).getByRole("button", { name: "Reorder" });
    // The only video has nothing to move past; the second image goes ahead of the first, past the video between them.
    await expect(grip(5)).toHaveCount(0);
    await grip(2).focus();
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => moved).toEqual([{ ids: [2], position: 0 }]);
  });

  test("Waiting separates Images, Videos and Dream and lets groups and jobs move without a drag @shared", async ({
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
    await queue
      .locator("[data-order]")
      .filter({ has: page.getByRole("heading", { name: /^Videos/ }) })
      .last()
      .getByRole("button", { name: "Reorder" })
      .first()
      .focus();
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => moves.at(-1)).toEqual({ ids: [20], position: 0 });
    // Inside the 2-image set, moving the second image up reorders it ahead of the first, which the
    // video moved before it now precedes.
    await queue.getByRole("button", { name: "More for Job 11", exact: true }).click();
    await page.getByRole("menuitem", { name: "Move Up", exact: true }).click();
    await expect.poll(() => moves.at(-1)).toEqual({ ids: [11], position: 1 });
  });
  test("Stop All stops at once, Dream's work too @shared", async ({ page }) => {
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
    await queue.getByRole("button", { name: "Stop All", exact: true }).click();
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

  test("An administrator pauses and resumes Dream for everyone", async ({ page }) => {
    // Held here alone, as the shared Studio's Dream is every spec's.
    let dreamHeld = false;
    const asked: boolean[] = [];
    const state = () => ({
      done: null,
      dreamHeld,
      failed: 0,
      held: false,
      heldGroups: [],
      heldModels: [],
      paused: false,
      queued: 0,
      running: 0,
    });
    await page.route(/\/api\/events(\?|$)/, () => {});
    await page.route("**/api/queue", (route) =>
      route.request().method() === "GET" ? route.fulfill({ json: state() }) : route.fallback(),
    );
    await page.route("**/api/admin/queue/dream", (route) => {
      dreamHeld = route.request().postDataJSON().paused;
      asked.push(dreamHeld);
      return route.fulfill({ json: state() });
    });
    if (isPhone(page)) await page.setViewportSize({ width: 320, height: 640 });
    const queue = await openActivity(page);
    const notice = queue.getByText("Dream is paused by an administrator.");
    const pause = queue.getByRole("button", { name: "Pause Dream", exact: true });
    await expect(pause).toBeVisible();
    await expect(notice).toHaveCount(0);
    // A–Z, on one line with the title even on the narrowest phone.
    const row = [
      queue.getByRole("heading", { name: "Activity", exact: true }),
      pause,
      queue.getByRole("button", { name: "Pause Generations", exact: true }),
      queue.getByRole("button", { name: "Stop All", exact: true }),
      queue.getByRole("button", { name: /^GPU Use/ }),
    ];
    await expect(row.at(-1)!).toBeVisible();
    const boxes = await Promise.all(row.map(async (part) => (await part.boundingBox())!));
    boxes.slice(1).forEach((box, i) => {
      const before = boxes[i]!;
      expect(box.x).toBeGreaterThanOrEqual(before.x + before.width - 1);
      expect(Math.abs(box.y + box.height / 2 - before.y - before.height / 2)).toBeLessThan(6);
    });
    // A title broken over two lines would be taller than its buttons.
    expect(boxes[0]!.height).toBeLessThan(boxes[1]!.height);
    const last = boxes.at(-1)!;
    expect(last.x + last.width).toBeLessThanOrEqual(page.viewportSize()!.width);

    await pause.click();
    await expect(notice).toBeVisible();
    await queue.getByRole("button", { name: "Resume Dream", exact: true }).click();
    await expect(notice).toHaveCount(0);
    await expect(pause).toBeVisible();
    expect(asked).toEqual([true, false]);
  });

  test("On a phone a waiting name shows whole, moves from its menu and, held, gives no time", async ({
    page,
  }) => {
    test.skip(!isPhone(page), "a wide screen has room for any name");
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
    await queue
      .locator('[data-activity-job="2"]')
      .getByRole("button", { name: `More for ${name}`, exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Move Up", exact: true }).click();
    await expect.poll(() => moves).toEqual([{ ids: [2], position: 0 }]);
  });
});

test("Generate on a phone greys out before the composer closes", async ({ page }) => {
  test.skip(!isPhone(page), "desktop keeps the composer open");
  await open(page, "/images");
  const sheet = page.getByRole("dialog", { name: "Composer", exact: true });
  await page.getByRole("textbox", { name: "Prompt", exact: true }).first().click();
  await expect(sheet.getByRole("button", { name: /Fixture Image/ }).first()).toBeVisible();
  await sheet.getByRole("textbox", { name: "Prompt", exact: true }).fill(unique("A sent kite"));
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await sheet.locator("[data-send]").click();
  await expect(sheet.locator("[data-send]")).toHaveAttribute("aria-disabled", "true");
  await expect(sheet).toHaveCount(0);
});

test("A waiting row names its model, then its reason, whole once opened", async ({ page }) => {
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
  await expect(line).toHaveText(`Fixture Image · ${reason} · Composer`);
  await queue.getByRole("button", { name: /^Harbour at dusk/ }).click();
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

test("Activity says what each cloud provider has left and opens Connections", async ({ page }) => {
  await page.route("**/api/plugins/cloud/text-credits", (route) =>
    route.fulfill({
      json: {
        dashboards: [],
        held: false,
        providers: [
          { label: "Grok", provider: "grok", used: 38, resetsAt: "2027-01-04T00:00:00Z" },
          {
            amounts: [{ available: 4.2, currency: "AUD" }],
            label: "DeepSeek",
            provider: "deepseek",
          },
        ],
      },
    }),
  );
  const queue = await openActivity(page);
  const credit = queue.getByRole("button", { name: "Open Cloud Credit", exact: true });
  await expect(credit).toHaveText(/DeepSeek · \$4\.20 Left.*Grok · 62% Left/);
  await credit.click();
  await expect(page).toHaveURL(/\/administration\/connections$/);
});
