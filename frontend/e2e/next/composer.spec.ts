import { expect, open, test, unique } from "../fixtures";

test("Build adds phrases by label, applies a pack over their sections and removes one", async ({
  page,
}) => {
  const own = unique("a cat on a windowsill");
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(own);
  await page.getByRole("button", { name: "Build", exact: true }).click();
  const build = page.getByRole("dialog", { name: "Build", exact: true });
  await build.getByRole("button", { name: "Golden Hour", exact: true }).click();
  await expect(build.getByRole("button", { name: "Remove golden hour light" })).toBeVisible();
  await build.getByRole("button", { name: "Film Noir", exact: true }).click();
  await build.getByRole("button", { name: "Remove low angle", exact: true }).click();
  const prompt = build.getByRole("group", { name: "In the Prompt", exact: true });
  await expect(prompt).toContainText(own);
  for (const kept of ["in a neon-lit alley", "cinematic still", "high-contrast chiaroscuro"])
    await expect(prompt.getByRole("button", { name: `Remove ${kept}` })).toBeVisible();
  await expect(prompt.getByRole("button", { name: "Remove low angle" })).toBeHidden();
  await expect(prompt.getByRole("button", { name: "Remove golden hour light" })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(build).toBeHidden();
});

test("An @ mention lists saved people and inserts the name", async ({ page, request }) => {
  const name = unique("Sora").replace(/\W/g, "");
  await request.put(`/api/plugins/library/items/people/${name.toLowerCase()}`, {
    data: { name, description: "Silver hair", data: { referenceIds: [] } },
  });
  await open(page, "/create");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill(`a portrait of @${name.slice(0, 4)}`);
  await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
  await expect(prompt).toHaveValue(`a portrait of @${name} `);
});

test("The reference picker lists in the chosen order and numbers a pick @shared", async ({
  page,
}) => {
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  await page.getByRole("button", { name: "Sort Newest" }).click();
  await page.getByRole("option", { name: "Oldest" }).click();
  await page
    .getByRole("button", { pressed: false })
    .filter({ has: page.locator("img") })
    .first()
    .click();
  await expect(page.getByRole("button", { pressed: true })).toHaveCount(1);
});

test("A press outside the composer collapses it without opening the tile beneath @shared", async ({
  page,
}) => {
  await open(page, "/images");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).click();
  await expect(page).toHaveURL(/\/create/);
  await page.locator('[role="button"][data-id]').first().click();
  await expect(page).toHaveURL(/\/images$/);
});
