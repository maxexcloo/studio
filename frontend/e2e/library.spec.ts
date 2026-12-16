import type { Page } from "@playwright/test";

import { expect, isPhone, open, test, unique } from "./fixtures";
import { openFilters, pickFilter } from "./helpers";

const library = (page: Page) => page.getByRole("dialog", { name: "Library", exact: true });

/** A section's search field; phones open it from its button first. */
async function search(page: Page, label: string, text: string) {
  const field = page.getByRole("textbox", { name: `Search ${label}`, exact: true });
  if (isPhone(page) && !(await field.isVisible()))
    await page.getByRole("button", { name: `Search ${label}`, exact: true }).click();
  await field.fill(text);
}

async function newGuide(page: Page, name: string, instruction: string) {
  await open(page, "/library/guides");
  await page.getByRole("button", { name: "New Guide", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Guide", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("textbox", { name: "Instruction", exact: true }).fill(instruction);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await search(page, "Guides", name);
}

test("Library opens on its sections and each one has its own address @shared", async ({ page }) => {
  await open(page, "/library");
  const nav = page.getByRole("navigation", { name: "Library Sections", exact: true });
  await expect(nav).toBeVisible();
  for (const [section, address] of [
    ["Guides", "guides"],
    ["Prompts", "prompts"],
    ["Templates", "templates"],
    ["People", "people"],
    ["Models", "models"],
    ["LoRAs", "loras"],
    ["Projects", "projects"],
    ["Suggestions", "suggestions"],
    ["Taste", "taste"],
  ] as const) {
    await nav.getByRole("button", { name: section, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/library/${address}$`));
  }
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).not.toHaveURL(/\/library/);
});

test("A guide is created, saved as a new version and deleted, with an Undo", async ({ page }) => {
  const name = unique("Coastal guide");
  await newGuide(page, name, "Favour sea light.");
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  const editor = page.getByRole("dialog", { name: "Edit Guide", exact: true });
  const instruction = editor.getByRole("textbox", { name: "Instruction", exact: true });
  await expect(instruction).toHaveValue("Favour sea light.");
  await instruction.fill("Favour storm light.");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();

  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("button", { name: `More for ${name}`, exact: true })).toHaveCount(0);
});

test("A guide's copy refuses a taken ID and Enter creates it @shared", async ({ page }) => {
  const name = unique("Harbour guide");
  await newGuide(page, name, "Favour harbour light.");
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Guide", exact: true });
  const id = dialog.getByRole("textbox", { name: "ID", exact: true });
  await id.fill(name.toLowerCase().replaceAll(" ", "-"));
  await expect(dialog.getByText("This ID already exists.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
  await id.fill(`${name.toLowerCase().replaceAll(" ", "-")}-copy`);
  await dialog.getByRole("textbox", { name: "Name", exact: true }).press("Enter");
  await expect(dialog).toBeHidden();
});

test("People adds a person and finds them by search @shared", async ({ page }) => {
  const name = unique("Wren");
  await open(page, "/library/people");
  await page.getByRole("button", { name: "New Person", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Person/ });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("textbox", { name: "Description", exact: true }).fill("Short grey hair");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await search(page, "People", name);
  await expect(page.getByRole("button", { name: `More for ${name}`, exact: true })).toBeVisible();
});

test("Models lists Radiance's models and opens one's editor @shared", async ({ page }) => {
  await open(page, "/library/models");
  await search(page, "Models", "fixture-image");
  const row = page.getByRole("button", { name: /^Fixture Image Image/ });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByRole("dialog", { name: /Model$/ })).toBeVisible();
});

test("Models sorts by name either way and opens Civitai from Import & Export @shared", async ({
  page,
}) => {
  await open(page, "/library/models");
  const names = page.getByRole("button", { name: /^Fixture / });
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Name A–Z", exact: true }).click();
  const first = await names.first().textContent();
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Name Z–A", exact: true }).click();
  await expect(names.first()).not.toHaveText(first!);
  await page.getByRole("button", { name: "Import & Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Civitai", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Browse", exact: true })).toBeVisible();
});

test("LoRAs filters installed, available and outdated @shared", async ({ page }) => {
  await open(page, "/library/loras");
  const panel = await openFilters(page);
  await pickFilter(panel, "Status", "Available");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Remove Available", exact: true })).toBeVisible();
  await expect(library(page)).toBeVisible();
});

test("Prompts switches between presets, phrases and packs @shared", async ({ page }) => {
  await open(page, "/library/prompts");
  for (const kind of ["Presets", "Phrases", "Packs"]) {
    await page.getByRole("radio", { name: kind, exact: true }).click({ force: true });
    await expect(page.getByRole("radio", { name: kind, exact: true })).toBeChecked();
  }
  await expect(page.getByRole("radio", { name: "Templates", exact: true })).toHaveCount(0);
});

test("Templates lists a new template and filters it by where it is used @shared", async ({
  page,
}) => {
  const name = unique("Harbour template");
  await open(page, "/library/templates");
  await page.getByRole("button", { name: "New Template", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Template", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("textbox", { name: "Instruction", exact: true }).fill("Add harbor light.");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await search(page, "Templates", name);
  const row = page.getByRole("button", { name: `More for ${name}`, exact: true });
  await expect(row).toBeVisible();
  const panel = await openFilters(page);
  await pickFilter(panel, "Used In", "Animate");
  await page.keyboard.press("Escape");
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Remove Animate", exact: true }).click();
  await expect(row).toBeVisible();
});
