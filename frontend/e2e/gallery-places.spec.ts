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
  await generate(request, { prompt: unique("A returning gull"), count: 8 });
  await page.goto("/images");
  await expect(page.locator("[data-gallery-view] [data-media-id]").first()).toBeVisible();
  await page.evaluate(() => window.scrollTo({ top: 800 }));
  // The place is a tile mid-view, out of view at the top of the gallery. Results arriving above
  // may reflow the grid around it by a row, but it stays in view.
  const id = await page.evaluate(() => {
    const tiles = [
      ...document.querySelectorAll<HTMLElement>("[data-gallery-view] [data-media-id]"),
    ];
    const middle = tiles.find((tile) => {
      const { top } = tile.getBoundingClientRect();
      return top >= 250 && top <= 500;
    });
    return middle!.dataset.mediaId!;
  });
  const placed = page.locator(`[data-gallery-view] [data-media-id="${id}"]`);
  await chooseView(page, "Runs");
  await expect(page).toHaveURL(/\/images\/runs$/);
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await chooseView(page, "Gallery");
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByRole("button", { name: "Gallery View", exact: true })).toBeFocused();
  await expect(placed).toBeInViewport();
});
