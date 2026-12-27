import { expect, generate, open, test, unique } from "./fixtures";
import { closeViewer, searchGallery, shown, tile } from "./helpers";

// The fake Radiance's vectors know nothing of what a picture shows, so the spec answers for them.
test("Search lists what it finds by meaning after its words' matches @shared", async ({
  page,
  request,
}) => {
  const words = unique("Rainy street");
  const [worded] = (await generate(request, { prompt: words })).results;
  const [first] = (await generate(request, { prompt: unique("Umbrellas") })).results;
  const [second] = (await generate(request, { prompt: unique("Wet road") })).results;
  const described = await Promise.all(
    [first!, second!].map(async (id) => (await request.get(`/api/media/${id}`)).json()),
  );
  let asked = 0;
  await page.route(
    (url) => url.pathname === "/api/media" && url.searchParams.get("meaning") === "true",
    async (route) => {
      asked++;
      const found = new URL(route.request().url()).searchParams.get("q") === words;
      await route.fulfill({ json: { items: found ? described : [] } });
    },
  );
  await open(page, "/images");
  await expect(tile(page, worded!)).toBeVisible();
  expect(asked).toBe(0);

  await searchGallery(page, words);
  await expect(page.getByRole("heading", { name: "Similar", exact: true })).toBeVisible();
  const ids = await page
    .locator(`a[data-id]${shown}`)
    .evaluateAll((all) => all.map((el) => Number((el as HTMLElement).dataset.id)));
  expect(ids).toEqual([worded, first, second]);

  // The viewer pages through what was found by meaning.
  await tile(page, first!).click();
  await expect(page.getByRole("status", { name: "Current Result" })).toHaveText("1 / 2");
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(new RegExp(`/images/${second}$`));
  await closeViewer(page);

  // A search nothing answers says so.
  await searchGallery(page, unique("Nothing"));
  await expect(page.getByText("No Matches", { exact: true })).toBeVisible();
});
