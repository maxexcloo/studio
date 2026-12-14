import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { action, closeViewer, searchGallery, swipe, tile, viewerReady } from "./helpers";

/** Opens a new result in the viewer once its actions show. */
async function view(page: Page, request: APIRequestContext) {
  const [media] = (await generate(request, { prompt: unique("A judged jetty") })).results;
  await open(page, `/images/${media}`);
  await viewerReady(page);
  return media!;
}

test("Like and Dislike show their state at once @shared", async ({ page, request }) => {
  await view(page, request);
  await action(page, "Like").click();
  await expect(action(page, "Unlike")).toBeVisible();
  await action(page, "Dislike").click();
  await expect(action(page, "Undo Dislike")).toBeVisible();
  await expect(action(page, "Like")).toBeVisible();
});

test("Delete asks first, then deletes the item and leaves it @shared", async ({
  page,
  request,
}) => {
  const media = await view(page, request);
  await page.keyboard.press("Delete");
  await page
    .getByRole("dialog", { name: "Delete Item", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page).not.toHaveURL(new RegExp(`/images/${media}$`));
  await expect.poll(async () => (await request.get(`/api/media/${media}`)).status()).toBe(404);
});

test("Like follows the shown item from one to the next and back", async ({
  page,
  request,
  browserName,
}) => {
  const prompt = unique("A starred pier");
  await generate(request, { prompt, count: 2 });
  await open(page, "/images");
  await searchGallery(page, prompt);
  const tiles = page.locator('[role="button"][data-id]');
  await expect(tiles).toHaveCount(2);
  const [first, second] = await tiles.evaluateAll((all) =>
    all.map((t) => t.getAttribute("data-id")),
  );
  await tiles.first().click();
  await viewerReady(page);
  // Chromium phones swipe through touch input; elsewhere the arrow keys move.
  const touch = isPhone(page) && browserName === "chromium";
  const move = async (onwards: boolean) =>
    touch
      ? swipe(page, onwards, page.viewportSize()!.height / 2)
      : page.keyboard.press(onwards ? "ArrowRight" : "ArrowLeft");

  await action(page, "Like").click();
  await expect(action(page, "Unlike")).toHaveAttribute("aria-pressed", "true");
  await move(true);
  await expect(page).toHaveURL(new RegExp(`/images/${second}$`));
  await expect(action(page, "Like")).toHaveAttribute("aria-pressed", "false");
  await move(false);
  await expect(page).toHaveURL(new RegExp(`/images/${first}$`));
  await expect(action(page, "Unlike")).toHaveAttribute("aria-pressed", "true");
  // Quick changes end in the last one chosen, here and on the server.
  await action(page, "Unlike").click();
  await action(page, "Like").click();
  await action(page, "Unlike").click();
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
  await expect(thumb(first, "Unlike")).toHaveCount(1);
  await expect(thumb(second, "Like")).toHaveCount(1);
});
