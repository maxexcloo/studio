import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { chooseView, openFilters, pickFilter, tile, viewButton } from "./helpers";

test("A view saved from Filters in a collection opens to the same items, until the collection is deleted", async ({
  page,
  request,
}) => {
  const made = (await generate(request, { prompt: unique("A saved cove"), count: 3 })).results;
  const [liked, unrated, outside] = made;
  for (const id of [liked, outside])
    await request.put(`/api/media/${id}/verdict`, { data: { verdict: "star" } });
  const collection = unique("Coves");
  const { id } = await (
    await request.post("/api/gallery/collections", { data: { name: collection } })
  ).json();
  await request.post(`/api/gallery/collections/${id}/media`, { data: { ids: [liked, unrated] } });

  await open(page, `/images?view=collection:${id}`);
  await expect(tile(page, unrated!)).toBeVisible();
  // Nothing is narrowed yet, so the menu says what to do first.
  await viewButton(page).click();
  await expect(
    page
      .getByRole("menuitem", { name: /^Save View…/ })
      .filter({ hasText: "Filter or sort first." }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");

  const panel = await openFilters(page);
  await expect(panel.getByRole("button", { name: "Save View…", exact: true })).toBeHidden();
  await pickFilter(panel, "Rating", "Liked");
  await panel.getByRole("button", { name: "Save View…", exact: true }).click();
  const name = unique("Liked coves");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(viewButton(page)).toHaveAccessibleName(new RegExp(`^${name}`));

  await chooseView(page, "All");
  await expect(tile(page, outside!)).toBeVisible();
  await chooseView(page, name);
  await expect(tile(page, liked!)).toBeVisible();
  await expect(tile(page, unrated!)).toHaveCount(0);
  await expect(tile(page, outside!)).toHaveCount(0);
  if (!isPhone(page))
    await expect(viewButton(page)).toHaveAccessibleName(new RegExp(`^${name}\\s*1$`));

  await request.delete(`/api/gallery/collections/${id}`);
  await expect(page.getByText("Collection Deleted", { exact: true })).toBeVisible();
});

test("A view saved in Runs opens to Runs @shared", async ({ page, request }) => {
  const prompt = unique("A saved run");
  await generate(request, { prompt, count: 2 });
  const name = unique("Saved runs");
  await request.post("/api/gallery/views", {
    data: { name, filters: { kind: "image", folded: true, q: prompt } },
  });
  await open(page, "/images");
  await chooseView(page, name);
  await expect(page.getByLabel("2 Items", { exact: true })).toBeVisible();
  await expect(viewButton(page)).toHaveAccessibleName(new RegExp(`^${name}\\s*1$`));
});
