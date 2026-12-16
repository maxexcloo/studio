import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { closeFilters, openFilters, pickFilter, searchFor, tile } from "./helpers";

test("Like and Dislike rate a tile without opening the viewer, and a Dislike undoes from the Disliked filter", async ({
  page,
  request,
}) => {
  const harbour = unique("Harbour");
  const [liked] = (await generate(request, { prompt: `${harbour} liked` })).results;
  const [disliked] = (await generate(request, { prompt: `${harbour} disliked` })).results;
  await open(page, "/images");
  const search = await searchFor(page, harbour, 2);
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
    tile(page, liked!).getByRole("button", { name: "Undo Like", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/images$/);

  // A disliked tile leaves at once; the Disliked filter finds it to undo.
  await rate(disliked!, "Dislike");
  await expect(tile(page, disliked!)).toBeHidden();
  // A phone's Search key gives the toolbar back with the query kept.
  if (isPhone(page)) await search.press("Enter");
  const filters = await openFilters(page);
  await pickFilter(filters, "Rating", "Disliked");
  await closeFilters(filters);
  await rate(disliked!, "Undo Dislike");
  await page.getByRole("button", { name: "Remove Disliked", exact: true }).click();
  await expect(tile(page, disliked!)).toBeVisible();
});
