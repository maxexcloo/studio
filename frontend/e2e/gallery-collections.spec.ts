import {
  chooseView,
  expect,
  generate,
  isPhone,
  test,
  tile,
  unique,
  withActiveFilters,
} from "./fixtures";

test("A selection becomes a new collection the view menu opens", async ({ page, request }) => {
  const kept = unique("A collected leaf");
  const left = unique("A loose leaf");
  const name = unique("Leaves");
  await generate(request, { prompt: kept });
  await generate(request, { prompt: left });
  await page.goto("/images");
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: `Select image: ${kept}`, exact: true }).click();
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Add to Collection", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New Collection…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Collection", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();

  await chooseView(page, name);
  await expect(tile(page, kept)).toBeVisible();
  await expect(tile(page, left)).toBeHidden();
  await chooseView(page, "Gallery");
  await expect(tile(page, left)).toBeVisible();
});

test("Runs lists each request's results as a run that opens in the gallery", async ({
  page,
  request,
}) => {
  const prompt = unique("A run of bells");
  await generate(request, { prompt });
  await page.goto("/images");
  await chooseView(page, "Runs");
  await expect(page).toHaveURL(/\/images\/runs$/);
  const search = page.getByRole("textbox", { name: "Search Runs", exact: true });
  if (isPhone(page)) await page.getByRole("button", { name: "Search Runs", exact: true }).click();
  await search.fill(prompt);
  // A run is named by its prompt until renamed.
  await page.getByRole("button", { name: prompt, exact: true }).click();
  await expect(tile(page, prompt)).toBeVisible();
  await withActiveFilters(page, (chips) =>
    expect(chips.getByText(prompt, { exact: true })).toBeVisible(),
  );
});
