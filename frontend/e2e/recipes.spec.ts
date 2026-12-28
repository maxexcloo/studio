import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { searchFor, tile } from "./helpers";

/** The Model chip, which reads as its model. */
const chip = (page: Page) =>
  page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name: /Fixture/ })
    .first();

const item = (page: Page, name: RegExp) => page.getByRole("menuitem", { name }).first();

test("The model picker saves the draft as a recipe and applies one around its prompt, offering a gone one's closest replacement", async ({
  page,
}) => {
  const [kept, lost] = [unique("Cove"), unique("Lost")];
  await page.request.put("/api/library/recipes", {
    data: { name: lost, kind: "image", model: "retired-image", settings: { steps: 9 } },
  });
  await open(page, "/create");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("a lighthouse at dusk");
  if (isPhone(page)) await page.getByRole("button", { name: "Done", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  // A dialog or a row picked closes the picker, which can still be sliding away.
  const openRecipes = () =>
    expect(async () => {
      if (!(await picker.isVisible())) await chip(page).click({ timeout: 1000 });
      await picker.getByRole("button", { name: "Recipes", exact: true }).click({ timeout: 1000 });
      await expect(item(page, /^Save as Recipe…/)).toBeVisible({ timeout: 1000 });
    }).toPass();
  const choose = async (name: string) => {
    await expect(picker).toBeHidden();
    await chip(page).click();
    await picker.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await expect(picker).toBeHidden();
  };

  await choose("Fixture Image");
  await openRecipes();
  await item(page, /^Save as Recipe…/).click();
  const naming = page.getByRole("dialog", { name: "Save as Recipe", exact: true });
  await naming.getByRole("textbox", { name: "Name", exact: true }).fill(kept);
  await naming.getByRole("button", { name: "Save", exact: true }).click();
  await expect(naming).toBeHidden();

  await choose("Fixture Inpaint");
  await openRecipes();
  await item(page, new RegExp(`^${kept}`)).click();
  await expect(chip(page)).toContainText("Fixture Image");
  await expect(prompt).toHaveValue("a lighthouse at dusk");

  await choose("Fixture Inpaint");
  await openRecipes();
  const gone = item(page, new RegExp(`^${lost}`));
  await expect(gone).toHaveAccessibleDescription(/^No longer available/);
  await gone.click();
  const replace = page.getByRole("dialog", { name: "Use the Closest Replacement?" });
  await expect(replace).toContainText(
    "Retired Image is no longer available. The closest replacement uses",
  );
  await replace.getByRole("button", { name: "Use Closest", exact: true }).click();
  await expect(chip(page)).not.toContainText("Fixture Inpaint");
  await expect(prompt).toHaveValue("a lighthouse at dusk");
});

test("An item is saved as a recipe, which another runs with @shared", async ({ page, request }) => {
  const [first, second, name] = [unique("A slate roof"), unique("A tin roof"), unique("Roofs")];
  const [saved] = (await generate(request, { prompt: first })).results;
  const [other] = (await generate(request, { prompt: second })).results;
  await open(page, "/images");
  await searchFor(page, first, 1);
  await tile(page, saved!).click({ button: "right" });
  await item(page, /^Save as Recipe…/).click();
  const naming = page.getByRole("dialog", { name: "Save as Recipe", exact: true });
  await naming.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await naming.getByRole("button", { name: "Save", exact: true }).click();
  await expect(naming).toBeHidden();
  await expect(page.getByText(`Saved ${name}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use in Composer", exact: true }).click();
  await expect(page).toHaveURL(/\/create$/);
  await expect(chip(page)).toContainText("Fixture Image");

  await open(page, "/images");
  await searchFor(page, second, 1);
  await tile(page, other!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "More in Recreate", exact: true }).click();
  await item(page, /^Run With Recipe/).click();
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/jobs"));
  await item(page, new RegExp(`^${name}`)).click();
  expect((await sent).postDataJSON()).toMatchObject({
    model: "fixture-image",
    parentId: other,
    request: { prompt: second },
  });
});
