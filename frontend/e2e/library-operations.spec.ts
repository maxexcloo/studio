import { type Page } from "@playwright/test";

import { expandComposer, expect, generate, isPhone, test, unique } from "./fixtures";

/** A Library section's search: in its toolbar on desktop, behind its button on phones. */
async function searchSection(page: Page, label: string, query: string) {
  const name = `Search ${label}`;
  const search = page.getByRole("textbox", { name, exact: true });
  // Phones open the search from its button, and it stays open once used.
  if (isPhone(page) && !(await search.isVisible()))
    await page.getByRole("button", { name, exact: true }).click();
  await search.fill(query);
}

test("Library opens on Presets and groups Model Setup, Prompting and Yours @shared", async ({
  page,
}) => {
  // The e2e Studio runs without studio-agent, so Files shows only once its deployment has one.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.goto("/images");
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByRole("region", { name: "Library: Presets", exact: true })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Library Sections", exact: true });
  const group = (name: string) => nav.getByRole("group", { name, exact: true });
  await expect(group("Model Setup").getByRole("link")).toHaveText(["Files", "LoRAs", "Models"]);
  await expect(group("Prompting").getByRole("link")).toHaveText(["Guides", "Templates"]);
  await expect(group("Yours").getByRole("link")).toHaveText(["People", "Presets"]);
  await expect(nav.getByRole("link", { name: "Presets", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await nav.getByRole("link", { name: "Guides", exact: true }).click();
  await expect(page).toHaveURL(/#guides$/);
  await nav.getByRole("link", { name: "Models", exact: true }).click();
  await expect(page).toHaveURL(/#models$/);
  await expect(page.getByRole("textbox", { name: "Search Models", exact: true })).toHaveAttribute(
    "placeholder",
    "Search",
  );
  await page.getByRole("button", { name: "Close Library", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
});

test("A preset saved in the composer is listed, renamed and deleted in Library", async ({
  page,
}) => {
  const name = unique("Harbour preset");
  const renamed = unique("Renamed preset");
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill("A calm harbour");
  await composer.getByRole("button", { name: "Presets", exact: true }).click();
  const presets = page.getByRole("dialog", { name: "Presets", exact: true });
  const field = presets.getByLabel("Preset Name", { exact: true });
  await field.fill(name);
  // A new name's first choice is Save as New Preset.
  await expect(presets.getByRole("option").first()).toHaveText(`Save as New Preset “${name}”`);
  await field.press("Enter");
  await expect(presets.getByRole("status")).toHaveText("Saved");

  await page.goto("/library#presets");
  await searchSection(page, "Presets", name);
  const row = page.getByRole("row", { name, exact: true });
  await expect(row).toContainText("Image");
  await row.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename…", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "Rename Preset", exact: true });
  await rename.getByRole("textbox", { name: "Name", exact: true }).fill(renamed);
  await rename.getByRole("textbox", { name: "Name", exact: true }).press("Enter");
  await expect(rename).toBeHidden();

  await searchSection(page, "Presets", renamed);
  const renamedRow = page.getByRole("row", { name: renamed, exact: true });
  await renamedRow.getByRole("button", { name: `Actions for ${renamed}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Preset", exact: true });
  await expect(confirm).toContainText(`Delete ${renamed}? Drafts made from it stay as they are.`);
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(renamedRow).toHaveCount(0);
});

test("Edit in Composer loads a Library preset into the draft", async ({ page }) => {
  const name = unique("Lighthouse preset");
  const prompt = unique("A lighthouse in fog");
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await composer.getByRole("button", { name: "Presets", exact: true }).click();
  const presets = page.getByRole("dialog", { name: "Presets", exact: true });
  const field = presets.getByLabel("Preset Name", { exact: true });
  await field.fill(name);
  // A new name's first choice is Save as New Preset.
  await expect(presets.getByRole("option").first()).toHaveText(`Save as New Preset “${name}”`);
  await field.press("Enter");
  await expect(presets.getByRole("status")).toHaveText("Saved");
  await page.keyboard.press("Escape");
  await composer.getByRole("button", { name: "Clear", exact: true }).click();

  await page.goto("/library#presets");
  await searchSection(page, "Presets", name);
  await page.getByRole("button", { name: `Edit ${name} in Composer`, exact: true }).click();
  const reopened = page
    .getByRole("region", { name: "Generate", exact: true })
    .or(page.getByRole("dialog", { name: "Generate", exact: true }));
  await expect(reopened.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
});

test("Files lists studio-agent's files, renames one and deletes it after confirming @shared", async ({
  page,
}) => {
  const name = `${unique("qa-file").replace(" ", "-")}.safetensors`;
  let files = [
    {
      directory: "models",
      family: "sdxl",
      modified: Date.now(),
      name,
      path: `/models/${name}`,
      size: 2_500_000,
      type: "image",
    },
  ];
  // The e2e Studio runs without studio-agent, so its answers stand in.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/plugins/library/files", (route) =>
    route.fulfill({ json: { downloads: [], files } }),
  );
  const renamed = name.replace(".safetensors", "-renamed.safetensors");
  await page.route("**/api/plugins/library/files/models/**", (route) => {
    if (route.request().method() === "PATCH") {
      files = files.map((file) => ({ ...file, name: renamed, path: `/models/${renamed}` }));
      return route.fulfill({ json: files[0] });
    }
    files = [];
    return route.fulfill({ json: { directory: "models", name: renamed } });
  });
  await page.goto("/library#files");
  // A row's actions name its file; the name itself may wrap at its punctuation.
  const actions = page.getByRole("button", { name: `Actions for ${name}`, exact: true });
  await expect(actions).toBeVisible();
  await expect(page.getByText("2.5 MB", { exact: true })).toBeVisible();
  // Its family reads as the seeded model names it (sdxl reads SDXL).
  await expect(page.getByRole("cell", { name: "Image", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "SDXL", exact: true })).toBeVisible();
  await actions.click();
  await page.getByRole("menuitem", { name: "Rename…", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "File Name" });
  await rename.getByRole("textbox", { name: "File Name" }).fill(renamed);
  await rename.getByRole("button", { name: "Rename" }).click();
  const renamedActions = page.getByRole("button", { name: `Actions for ${renamed}`, exact: true });
  await renamedActions.click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete File" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(renamedActions).toHaveCount(0);
});

test("Library › Models shows each model's runs over the last 30 days @shared", async ({
  page,
  request,
}) => {
  await generate(request, { prompt: unique("Counted run") });
  await page.goto("/library#models");
  await expect(page.getByRole("row", { name: "Fixture Image", exact: true })).toContainText(
    /\d+ Runs?/,
  );
});

test("Library hides Files while Studio has no studio-agent @shared", async ({ page }) => {
  await page.goto("/library#files");
  // An unknown section opens the initial one, Presets.
  await expect(page.getByRole("region", { name: "Library: Presets", exact: true })).toBeVisible();
  if (!isPhone(page))
    await expect(
      page
        .getByRole("navigation", { name: "Library Sections", exact: true })
        .getByRole("link", { name: "Files", exact: true }),
    ).toHaveCount(0);
});

test("Use in Composer puts a Library model and person into the image draft", async ({ page }) => {
  const name = unique("Wren");
  const saved = await page.request.put(
    `/api/plugins/library/items/people/${name.toLowerCase().replace(/\W+/g, "-")}`,
    { data: { data: {}, description: "Short grey hair", name, version: 0 } },
  );
  expect(saved.ok()).toBe(true);
  const composer = page
    .getByRole("region", { name: "Generate", exact: true })
    .or(page.getByRole("dialog", { name: "Generate", exact: true }));

  await page.goto("/library#models");
  await searchSection(page, "Models", "Fixture Image");
  await page.getByRole("button", { name: "Actions for Fixture Image", exact: true }).click();
  await page.getByRole("menuitem", { name: "Use in Composer", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(composer.getByRole("combobox", { name: "Model", exact: true })).toContainText(
    "Fixture Image",
  );

  await page.goto("/library#people");
  await searchSection(page, "People", name);
  await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Use in Composer", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    new RegExp(`@${name}$`),
  );
});

test("A model's editor shows Radiance's card instead of asking what it makes", async ({ page }) => {
  await page.goto("/library#models");
  await searchSection(page, "Models", "Fixture Image");
  await page.getByRole("button", { name: "Actions for Fixture Image", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: /Model/ });
  const card = editor.getByRole("region", { name: "Radiance", exact: true });
  for (const fact of ["Makes", "Images", "Edits"])
    await expect(card.getByText(fact, { exact: true })).toBeVisible();
  await expect(editor.getByRole("radiogroup", { name: "Makes" })).toHaveCount(0);
  await expect(editor.getByRole("combobox", { name: "Family", exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
});
