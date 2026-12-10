import type { Page } from "@playwright/test";

import { expect, isPhone, open, test, unique } from "../fixtures";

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
  await page.getByRole("button", { name: "New", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Guide", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("textbox", { name: "Instruction", exact: true }).fill(instruction);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await search(page, "guides", name);
}

test("Library opens on its sections and each one has its own address @shared", async ({ page }) => {
  await open(page, "/library");
  const nav = page.getByRole("navigation", { name: "Library sections", exact: true });
  await expect(nav).toBeVisible();
  for (const [section, address] of [
    ["Guides", "guides"],
    ["People", "people"],
    ["Models", "models"],
    ["LoRAs", "loras"],
  ] as const) {
    await nav.getByRole("button", { name: section, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/library/${address}$`));
  }
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).not.toHaveURL(/\/library/);
});

test("A guide is created, saved as a new version and deleted", async ({ page }) => {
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
  await page
    .getByRole("dialog", { name: /^Delete/ })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByRole("button", { name: `More for ${name}`, exact: true })).toHaveCount(0);
});

test("People adds a person and finds them by search @shared", async ({ page }) => {
  const name = unique("Wren");
  await open(page, "/library/people");
  await page.getByRole("button", { name: "New Person", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Person/ });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("textbox", { name: "Description", exact: true }).fill("Short grey hair");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await search(page, "people", name);
  await expect(page.getByRole("button", { name: `More for ${name}`, exact: true })).toBeVisible();
});

test("Models lists Radiance's models and opens one's editor @shared", async ({ page }) => {
  await open(page, "/library/models");
  await search(page, "models", "fixture-image");
  const row = page.getByRole("button", { name: /^fixture-image image/ });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByRole("dialog", { name: /fixture-image|Fixture Image/ })).toBeVisible();
});

test("LoRAs splits installed from available and outdated @shared", async ({ page }) => {
  await open(page, "/library/loras");
  await expect(page.getByRole("radio", { name: /^Installed/ })).toBeChecked();
  await page.getByRole("radio", { name: /^Available/ }).click({ force: true });
  await expect(page.getByRole("radio", { name: /^Available/ })).toBeChecked();
  await expect(library(page)).toBeVisible();
});

test("Presets, templates, phrases and packs sit in one section @shared", async ({ page }) => {
  await open(page, "/library/presets");
  for (const kind of ["Presets", "Templates", "Phrases", "Packs"]) {
    await page.getByRole("radio", { name: kind, exact: true }).click({ force: true });
    await expect(page.getByRole("radio", { name: kind, exact: true })).toBeChecked();
  }
});
