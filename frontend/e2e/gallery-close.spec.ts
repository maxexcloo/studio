import { expect, generate, open, test, unique } from "./fixtures";
import { closeViewer, searchMedia, shown, tile } from "./helpers";

test("Search lists its words as typed, then in any order, then Close Matches @shared", async ({
  page,
  request,
}) => {
  const [rainy, street, night] = unique("Rainy street at night lamp").split(" ").slice(-3);
  const make = async (prompt: string) => (await generate(request, { prompt })).results[0]!;
  // The best match is the oldest, so the newest first would list them the other way round.
  const typed = await make(`${rainy} ${street} at ${night}`);
  const every = await make(`${night} falls on a ${street}, ${rainy}`);
  const close = await make(`${street} by ${night}`);
  const one = await make(`${rainy} alone`);
  await open(page, "/images");
  await expect(tile(page, one)).toBeVisible();

  await searchMedia(page, `a ${rainy} ${street} at ${night}`);
  const heading = page.getByRole("heading", { name: "Close Matches", exact: true });
  await expect(heading).toBeVisible();
  const ids = () =>
    page
      .locator(`a[data-id]${shown}`)
      .evaluateAll((all) => all.map((el) => Number((el as HTMLElement).dataset.id)));
  await expect.poll(ids).toEqual([typed, every, close]);

  // The viewer pages on from the best matches into the close ones.
  await tile(page, every).click();
  await expect(page.getByRole("status", { name: "Current Result" })).toHaveText("2 / 3");
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(new RegExp(`/images/${close}$`));
  await closeViewer(page);

  // Two words need both, so nothing is close.
  await searchMedia(page, `${street} ${night}`);
  await expect(heading).toBeHidden();
  await expect.poll(async () => (await ids()).toSorted()).toEqual([typed, every, close].toSorted());

  await searchMedia(page, unique("Nothing"));
  await expect(page.getByText("No Matches", { exact: true })).toBeVisible();
});
