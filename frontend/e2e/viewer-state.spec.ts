import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { action, closeViewer, searchGallery, swipe, tile, viewerReady, viewNew } from "./helpers";

test("Like and Dislike show their state at once @shared", async ({ page, request }) => {
  await viewNew(page, request);
  await action(page, "Like").click();
  await expect(action(page, "Undo Like")).toBeVisible();
  await action(page, "Dislike").click();
  await expect(action(page, "Undo Dislike")).toBeVisible();
  await expect(action(page, "Like")).toBeVisible();
});

test("Delete asks first, then deletes the item and leaves it @shared", async ({
  page,
  request,
}) => {
  const { media } = await viewNew(page, request);
  await page.keyboard.press("Delete");
  await page
    .getByRole("dialog", { name: "Delete Item", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page).not.toHaveURL(new RegExp(`/images/${media}$`));
  await expect.poll(async () => (await request.get(`/api/media/${media}`)).status()).toBe(404);
});

/** Opens the first of two new results in the viewer, with a way to move between them. */
async function viewPair(page: Page, request: APIRequestContext, browserName: string) {
  const prompt = unique("A paired pier");
  await generate(request, { prompt, count: 2 });
  await open(page, "/images");
  await searchGallery(page, prompt);
  const tiles = page.locator("a[data-id]:not([inert] *)");
  await expect(tiles).toHaveCount(2);
  const [first, second] = await tiles.evaluateAll((all) =>
    all.map((t) => t.getAttribute("data-id")),
  );
  await tiles.first().click();
  await viewerReady(page);
  // Chromium phones swipe through touch input; elsewhere the arrow keys move.
  const touch = isPhone(page) && browserName === "chromium";
  const shown = page.locator(".pswp__item:not([aria-hidden='true'])");
  const move = async (onwards: boolean) => {
    if (!touch) return page.keyboard.press(onwards ? "ArrowRight" : "ArrowLeft");
    // A swipe caught while the last one still slides may not carry.
    await expect.poll(async () => Math.abs((await shown.boundingBox())!.x)).toBeLessThan(1);
    await swipe(page, onwards, page.viewportSize()!.height / 2);
  };
  return { first, second, move, prompt };
}

test("A deleted item's slide is gone once the viewer steps off it", async ({
  page,
  request,
  browserName,
}) => {
  const { second } = await viewPair(page, request, browserName);
  await page.keyboard.press("Delete");
  await page
    .getByRole("dialog", { name: "Delete Item", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/images/${second}$`));
  await viewerReady(page);
  await page.keyboard.press("ArrowLeft");
  await expect(page).toHaveURL(new RegExp(`/images/${second}$`));
});

test("A result arriving while the viewer is open can be reached in front of it", async ({
  page,
  request,
  browserName,
}) => {
  const { first, move, prompt } = await viewPair(page, request, browserName);
  const [arrived] = (await generate(request, { prompt: `${prompt} again` })).results;
  // The shown item stays until the new one, once it joins in front, is moved to.
  await expect(async () => {
    await expect(page).toHaveURL(new RegExp(`/images/(${first}|${arrived})$`));
    await move(false);
    await expect(page).toHaveURL(new RegExp(`/images/${arrived}$`), { timeout: 1000 });
  }).toPass();
});

test("Run Again's progress shows only over the item it runs from", async ({
  page,
  request,
  browserName,
}) => {
  const { first, move } = await viewPair(page, request, browserName);
  // A run still waiting, which the fake Radiance finishes too quickly to catch.
  await page.route("**/api/jobs", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          json: {
            action: "recreate",
            createdAt: 1,
            id: 990001,
            kind: "image",
            model: "fixture-image",
            origin: "composer",
            parentId: Number(first),
            progress: 0,
            prompt: "",
            provider: "radiance",
            queuePosition: 1,
            requestSummary: {},
            results: null,
            retryable: true,
            status: "queued",
            updatedAt: 1,
          },
        })
      : route.continue(),
  );
  const progress = page.getByRole("progressbar", { name: "Run Again", exact: true });
  await page.keyboard.press("r");
  await expect(progress).toBeVisible();
  await move(true);
  await expect(progress).toBeHidden();
  await move(false);
  await expect(page).toHaveURL(new RegExp(`/images/${first}$`));
  await expect(progress).toBeVisible();
});

test("Like follows the shown item from one to the next and back", async ({
  page,
  request,
  browserName,
}) => {
  const { first, second, move } = await viewPair(page, request, browserName);

  await action(page, "Like").click();
  await expect(action(page, "Undo Like")).toHaveAttribute("aria-pressed", "true");
  await move(true);
  await expect(page).toHaveURL(new RegExp(`/images/${second}$`));
  await expect(action(page, "Like")).toHaveAttribute("aria-pressed", "false");
  await move(false);
  await expect(page).toHaveURL(new RegExp(`/images/${first}$`));
  await expect(action(page, "Undo Like")).toHaveAttribute("aria-pressed", "true");
  // Quick changes end in the last one chosen, here and on the server.
  await action(page, "Undo Like").click();
  await action(page, "Like").click();
  await action(page, "Undo Like").click();
  await expect(action(page, "Like")).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(
      async () =>
        ((await (await request.get(`/api/media/${first}`)).json()) as { verdict: string }).verdict,
    )
    .toBe("neutral");
  await action(page, "Like").click();
  await move(true);
  await expect(action(page, "Like")).toHaveAttribute("aria-pressed", "false");
  await closeViewer(page);
  // The tiles agree with the viewer.
  const thumb = (id: string | null, name: string) =>
    tile(page, Number(id)).getByRole("button", { name, exact: true });
  await expect(thumb(first, "Undo Like")).toHaveCount(1);
  await expect(thumb(second, "Undo Like")).toHaveCount(0);
});

test("A click on an action or on the media neither closes nor zooms the viewer @shared", async ({
  page,
  request,
}) => {
  const { media } = await viewNew(page, request);
  const level = page.getByRole("button", { name: /^(Fit|Fill|Actual Size|Zoom)$/ });
  await action(page, "Like").click();
  await action(page, "Copy Prompt").click();
  const before = await level.textContent();
  // The middle of the media, left of the Details panel.
  const { width, height } = page.viewportSize()!;
  await page.mouse.click((width - 384) / 2, height / 2);
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
  await expect(action(page, "Recreate")).toBeVisible();
  await expect(level).toHaveText(before!);
  await expect(action(page, "Undo Like")).toHaveAttribute("aria-pressed", "true");
});

test("Closing the viewer after paging far lands on the last item shown", async ({
  page,
  request,
  browserName,
}) => {
  const prompt = unique("A paged quay");
  await Promise.all(
    Array.from({ length: 3 }, (_, i) => generate(request, { prompt: `${prompt} ${i}`, count: 4 })),
  );
  const order = (
    (await (await request.get(`/api/media?q=${encodeURIComponent(prompt)}`)).json()) as {
      items: { id: number }[];
    }
  ).items.map((m) => m.id);
  // Pages of four, so paging to the eleventh result fetches two pages past the first.
  const fetched = new Set<number>();
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("q") !== prompt) return route.continue();
    url.searchParams.set("limit", "4");
    // A request the app drops meanwhile, such as a superseded search, has no answer to read.
    const answer = await route.fetch({ url: url.toString() }).catch(() => undefined);
    const json = (await answer?.json().catch(() => undefined)) as
      | { items?: { id: number }[] }
      | undefined;
    if (!answer || !json) return route.abort().catch(() => {});
    for (const m of json.items ?? []) fetched.add(m.id);
    return route.fulfill({ response: answer, json }).catch(() => {});
  });
  await open(page, "/images");
  // The viewer keeps the list it opens on, so the tap waits for the search to apply.
  const searched = page.waitForResponse((r) => new URL(r.url()).searchParams.get("q") === prompt);
  await searchGallery(page, prompt);
  await searched;
  await tile(page, order[0]!).click();
  await viewerReady(page);
  // Chromium phones swipe through touch input; elsewhere the arrow keys move. Each step waits for
  // its item's page, as a step at the loaded end only asks for more; one that starts while the last
  // slide still settles doesn't page, so it goes again.
  const touch = isPhone(page) && browserName === "chromium";
  for (const id of order.slice(1, 11)) {
    const next = new RegExp(`/images/${id}$`);
    await expect.poll(() => fetched.has(id)).toBe(true);
    await expect(async () => {
      if (next.test(page.url())) return;
      if (touch) await swipe(page, true, page.viewportSize()!.height / 2);
      else await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(next, { timeout: 1000 });
    }).toPass();
  }
  await closeViewer(page);
  await expect(tile(page, order[10]!)).toBeInViewport({ ratio: 1 });
});

test("The viewer asks ahead for every menu's suggestions, so a menu opens with them", async ({
  page,
  request,
}) => {
  const asked: string[] = [];
  await page.route("**/api/plugins/chat/next-steps/*", (route) => {
    const url = new URL(route.request().url());
    const mode = url.searchParams.get("mode") ?? "";
    asked.push(`${mode}${url.searchParams.get("speculative") ? " ahead" : ""}`);
    const steps = [{ label: `Suggested ${mode || "Change"}`, request: "Make it dusk" }];
    return route.fulfill({
      json: { mediaId: Number(url.pathname.split("/").pop()), mode, steps, motion: steps },
    });
  });
  await viewNew(page, request);
  // No menu has opened, yet every menu's suggestions are asked for, only from the cloud.
  await expect
    .poll(() => [...asked].sort())
    .toEqual(["animate ahead", "edit ahead", "recreate ahead"]);
  await action(page, "Edit").click();
  await expect(page.getByRole("menuitem", { name: "Suggested edit", exact: true })).toBeVisible();
  expect(asked).toHaveLength(3);
});

test("Download names a GIF in the making with a spinner, then saves it @shared", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("A judged tide") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/media/*/gif", async (route) => {
    await held;
    await route.fulfill({ contentType: "image/gif", body: Buffer.from("GIF89a") });
  });
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  await action(page, "Download").click();
  await page.getByRole("menuitem", { name: "GIF", exact: true }).click();
  await expect(action(page, "Making GIF")).toBeVisible();
  const saved = page.waitForEvent("download");
  release();
  expect((await saved).suggestedFilename()).toMatch(/\.gif$/);
  await expect(action(page, "Download")).toBeVisible();
});

test("? lists the viewer's keys in the shortcuts sheet @shared", async ({ page, request }) => {
  await viewNew(page, request);
  await page.keyboard.press("Shift+Slash");
  const keys = page.getByRole("dialog", { name: "Keyboard Shortcuts", exact: true });
  await expect(keys.getByText("Thumbnails", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(keys).toBeHidden();
  await expect(page.getByRole("dialog", { name: "Viewer", exact: true })).toBeVisible();
});
