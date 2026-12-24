import type { Page } from "@playwright/test";

import { expect, open, test, unique } from "./fixtures";

// Likes and Dislikes save whole sides, so their tests take turns.
test.describe.configure({ mode: "serial" });

test("Taste adds, edits and removes a note @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  const text = unique("Soft window light on denim");
  await page.getByRole("button", { name: "New Note", exact: true }).click();
  const add = page.getByRole("dialog", { name: "New Note", exact: true });
  await add.getByRole("textbox", { name: "Note", exact: true }).fill(text);
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(text, { exact: true })).toBeVisible();

  const edited = `${text}, quiet laundromat`;
  await page.getByRole("button", { name: `More for ${text}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Note", exact: true });
  await edit.getByRole("textbox", { name: "Note", exact: true }).fill(edited);
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(edited, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: `More for ${edited}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
  await expect(page.getByText(edited, { exact: true })).toBeHidden();
});

/** One of Taste's lists: Always, Never, Likes or Dislikes. */
const list = (page: Page, name: string) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name, exact: true, level: 3 }) });

test("Taste keeps Always and Never as lists of their own @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  // Only a prompt can always include something, so Always takes words alone.
  const always = list(page, "Always");
  await expect(always.getByRole("button", { name: /^Add / })).toHaveText(["Add Word"]);
  await always.getByRole("button", { name: "Add Word", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add Word to Always", exact: true });
  await dialog.getByRole("textbox", { name: "Word or Phrase", exact: true }).fill("film grain");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  const word = always.getByRole("button", { name: "Remove film grain", exact: true });
  await expect(word).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove film grain", exact: true })).toHaveCount(1);

  const never = list(page, "Never");
  await never.getByRole("button", { name: "Add Shape", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Portrait", exact: true }).click();
  await page.keyboard.press("Escape");
  const shape = never.getByRole("button", { name: "Remove Portrait", exact: true });
  await expect(shape).toBeVisible();
  // Adding it to Dislikes moves it there: a value sits in one list.
  await list(page, "Dislikes").getByRole("button", { name: "Add Shape", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Portrait", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(shape).toBeHidden();
  await list(page, "Dislikes")
    .getByRole("button", { name: "Remove Portrait", exact: true })
    .click();
  await word.click();
  await expect(word).toBeHidden();
});

test("Taste adds a model to Likes from a searchable picker and takes it off again @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/taste");
  await list(page, "Likes").getByRole("button", { name: "Add Model", exact: true }).click();
  const picker = page.getByRole("dialog", {
    name: "Add Model to Likes",
    exact: true,
  });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Image");
  // A row's name carries its subtitle after the model's name.
  const choice = picker.getByRole("button", { name: /^Fixture Image(?!\w)/ });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "Remove Fixture Image", exact: true }),
  ).toBeVisible();
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "false");
});

test("Taste adds a shape to Dislikes from its own menu and takes it off again @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/taste");
  await list(page, "Dislikes").getByRole("button", { name: "Add Shape", exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitemcheckbox")).toHaveText(["Square", "Landscape", "Portrait"]);
  const landscape = menu.getByRole("menuitemcheckbox", { name: "Landscape", exact: true });
  await landscape.click();
  await expect(landscape).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  const chip = page.getByRole("button", { name: "Remove Landscape", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste adds a resolution range to Likes, as the gallery's Size filter names them @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/taste");
  await list(page, "Likes").getByRole("button", { name: "Add Resolution", exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitemcheckbox")).toHaveText([
    "Up to 1K",
    "1K–1.5K",
    "1.5K–2K",
    "Over 2K",
  ]);
  await menu.getByRole("menuitemcheckbox", { name: "1K–1.5K", exact: true }).click();
  await page.keyboard.press("Escape");
  const chip = page.getByRole("button", { name: "Remove 1K–1.5K", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste adds a LoRA role to Dislikes from its own menu @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await list(page, "Dislikes").getByRole("button", { name: "Add Role", exact: true }).click();
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitemcheckbox", { name: "Style", exact: true }).click();
  await page.keyboard.press("Escape");
  const chip = page.getByRole("button", { name: "Remove Style", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste likes one side of a trait at a time @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await list(page, "Likes").getByRole("button", { name: "Add Trait", exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitemcheckbox")).toHaveText([
    "Censored",
    "Uncensored",
    "Cloud",
    "Local",
    "Fast",
    "Slow",
    "With LoRAs",
    "Without LoRAs",
  ]);
  // The menu stays open, each pick taking the place of its opposite.
  const withLoRAs = menu.getByRole("menuitemcheckbox", { name: "With LoRAs", exact: true });
  const withoutLoRAs = menu.getByRole("menuitemcheckbox", { name: "Without LoRAs", exact: true });
  await withLoRAs.click();
  await expect(withLoRAs).toHaveAttribute("aria-checked", "true");
  await withoutLoRAs.click();
  await expect(withoutLoRAs).toHaveAttribute("aria-checked", "true");
  await expect(withLoRAs).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  const chip = page.getByRole("button", { name: "Remove Without LoRAs", exact: true });
  await expect(chip).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove With LoRAs", exact: true })).toBeHidden();
  await chip.click();
  await expect(chip).toBeHidden();
});
