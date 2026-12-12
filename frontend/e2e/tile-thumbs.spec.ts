import { expect, generate, open, test, unique } from "./fixtures";
import { searchGallery, tile } from "./helpers";

test("Like and Dislike on a tile rate it without opening the viewer", async ({ page, request }) => {
  const harbour = unique("Harbour");
  const [liked] = (await generate(request, { prompt: `${harbour} liked` })).results;
  const [disliked] = (await generate(request, { prompt: `${harbour} disliked` })).results;
  await open(page, "/images");
  await searchGallery(page, harbour);
  await tile(page, liked!).hover();
  await tile(page, liked!).getByRole("button", { name: "Like", exact: true }).click();
  await expect(
    tile(page, liked!).getByRole("button", { name: "Unlike", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/images$/);

  await tile(page, disliked!).hover();
  await tile(page, disliked!).getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(tile(page, disliked!)).toBeHidden();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(tile(page, disliked!)).toBeVisible();
});
