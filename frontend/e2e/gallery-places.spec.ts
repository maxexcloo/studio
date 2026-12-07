import { chooseView, expect, generate, test, tile, unique } from "./fixtures";

test("A new search keeps the current results until its own arrive @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A kept cairn");
  await generate(request, { prompt });
  await page.goto("/images");
  const search = page.getByRole("textbox", { name: "Search Gallery", exact: true });
  await search.fill(prompt);
  await expect(tile(page, prompt)).toBeVisible();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/media\?.*q=Nothing/, async (route) => {
    await held;
    await route.continue();
  });
  const searched = page.waitForRequest(/\/api\/media\?.*q=Nothing/);
  await search.fill(unique("Nothing like it"));
  await searched;
  await expect(tile(page, prompt)).toBeVisible();
  release();
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
});

test("Leaving Runs returns to the gallery's place @shared", async ({ page, request }) => {
  await generate(request, { prompt: unique("A returning gull"), n: 8 });
  await page.goto("/images");
  await expect(page.locator("[data-gallery-view] [data-media-id]").first()).toBeVisible();
  // The place is the first tile at the top of the view, which new results above don't move.
  const place = () =>
    page.evaluate(() => {
      const tiles = [...document.querySelectorAll("[data-gallery-view] [data-media-id]")];
      const tops = tiles.map((tile) => ({
        id: (tile as HTMLElement).dataset.mediaId,
        top: Math.round(tile.getBoundingClientRect().top),
      }));
      return tops.filter(({ top }) => top >= 0).sort((a, b) => a.top - b.top)[0];
    });
  await page.evaluate(() => window.scrollTo({ top: 300 }));
  const left = await place();
  await chooseView(page, "Runs");
  await expect(page).toHaveURL(/\/images\/runs$/);
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await chooseView(page, "Gallery");
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByRole("button", { name: "Gallery View", exact: true })).toBeFocused();
  await expect.poll(place).toEqual(left);
});
