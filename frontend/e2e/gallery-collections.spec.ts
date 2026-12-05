import { chooseView, expect, generate, isPhone, test, tile, unique } from "./fixtures";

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
  await page.getByRole("button", { name: "Select Items" }).click();

  await chooseView(page, name);
  await expect(tile(page, kept)).toBeVisible();
  await expect(tile(page, left)).toBeHidden();
  await chooseView(page, "Gallery");
  await expect(tile(page, left)).toBeVisible();
});

test("Sets lists each request's results as a set that opens in the gallery", async ({
  page,
  request,
}) => {
  const prompt = unique("A set of bells");
  await generate(request, { prompt });
  await page.goto("/images");
  await chooseView(page, "Sets");
  await expect(page).toHaveURL(/\/images\/sets$/);
  const search = page.getByRole("textbox", { name: "Search Sets", exact: true });
  if (isPhone(page)) await page.getByRole("button", { name: "Search Sets", exact: true }).click();
  await search.fill(prompt);
  // A set is named by its prompt until renamed.
  await page.getByRole("button", { name: prompt, exact: true }).click();
  await expect(tile(page, prompt)).toBeVisible();
});
