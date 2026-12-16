import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { searchFor, tile } from "./helpers";

test("Like and Dislike rate a tile without opening the viewer", async ({ page, request }) => {
  const harbour = unique("Harbour");
  const [liked] = (await generate(request, { prompt: `${harbour} liked` })).results;
  const [disliked] = (await generate(request, { prompt: `${harbour} disliked` })).results;
  await open(page, "/images");
  await searchFor(page, harbour, 2);
  // A hovering pointer has the tile's own buttons; a phone tile's menu holds them.
  const rate = async (id: number, name: string) => {
    if (isPhone(page)) {
      await tile(page, id).click({ button: "right" });
      // The item says its shortcut beside its name.
      await page.getByRole("menu").getByText(name, { exact: true }).click();
    } else {
      await tile(page, id).hover();
      await tile(page, id).getByRole("button", { name, exact: true }).click();
    }
  };
  await rate(liked!, "Like");
  await expect(
    tile(page, liked!).getByRole("button", { name: "Unlike", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/images$/);

  await rate(disliked!, "Dislike");
  await expect(tile(page, disliked!)).toBeHidden();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(tile(page, disliked!)).toBeVisible();
});
