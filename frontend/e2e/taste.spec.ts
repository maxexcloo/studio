import type { Page } from "@playwright/test";

import { expect, isPhone, open, test, unique } from "./fixtures";
import { pick } from "./helpers";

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

/** One of the lists: Always and Never on Prompt Rules, Likes and Dislikes on Taste. */
const list = (page: Page, name: string) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name, exact: true, level: 3 }) });

/** Opens a list's one Add menu at a kind, such as Shape. */
async function addKind(page: Page, name: string, kind: string) {
  await list(page, name).getByRole("button", { name: "Add", exact: true }).click();
  await pick(page, kind);
}

/** Ticks a value in the open submenu; a mouse moving into it reads to Kobalte as leaving the menu, so phones tap. */
const tick = (page: Page, name: string) => {
  const item = page.getByRole("menuitemcheckbox", { name, exact: true });
  return isPhone(page) ? item.tap() : item.click();
};

/** Closes every open menu. */
const close = (page: Page) =>
  expect(async () => {
    if (await page.getByRole("menu").count()) await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  }).toPass();

test("Prompt Rules keep Always and Never apart from Taste @shared", async ({ page }) => {
  await open(page, "/settings/prompt-rules");
  // Only a prompt can always include something, so Always takes words alone.
  const always = list(page, "Always");
  await expect(always.getByRole("button", { name: /^Add/ })).toHaveText(["Add Word"]);
  await always.getByRole("button", { name: "Add Word", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add Word to Always", exact: true });
  await dialog.getByRole("textbox", { name: "Word or Phrase", exact: true }).fill("film grain");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  const word = always.getByRole("button", { name: "Remove film grain", exact: true });
  await expect(word).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove film grain", exact: true })).toHaveCount(1);

  const never = list(page, "Never");
  await addKind(page, "Never", "Shape");
  await tick(page, "Portrait");
  await close(page);
  const shape = never.getByRole("button", { name: "Remove Portrait", exact: true });
  await expect(shape).toBeVisible();
  // Adding it to Dislikes moves it there: a value sits in one list.
  await open(page, "/dream-settings/taste");
  await addKind(page, "Dislikes", "Shape");
  await tick(page, "Portrait");
  await close(page);
  await list(page, "Dislikes")
    .getByRole("button", { name: "Remove Portrait", exact: true })
    .click();
  await open(page, "/settings/prompt-rules");
  await expect(shape).toBeHidden();
  await word.click();
  await expect(word).toBeHidden();
});

test("Taste adds a model to Likes by family and takes it off again @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Likes", "Model");
  const choice = page.getByRole("menuitemcheckbox", { name: "Fixture Image", exact: true });
  await tick(page, "Fixture Image");
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await tick(page, "Fixture Image");
  await expect(choice).toHaveAttribute("aria-checked", "false");
  await close(page);
  await expect(
    page.getByRole("button", { name: "Remove Fixture Image", exact: true }),
  ).toBeHidden();
});

test("Taste adds a shape to Dislikes from its own menu and takes it off again @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Dislikes", "Shape");
  await expect(page.getByRole("menuitemcheckbox")).toHaveText(["Square", "Landscape", "Portrait"]);
  await tick(page, "Landscape");
  await expect(
    page.getByRole("menuitemcheckbox", { name: "Landscape", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await close(page);
  const chip = page.getByRole("button", { name: "Remove Landscape", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste adds a resolution range to Likes, as the gallery's Size filter names them @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Likes", "Resolution");
  await expect(page.getByRole("menuitemcheckbox")).toHaveText([
    "Up to 1K",
    "1K–1.5K",
    "1.5K–2K",
    "Over 2K",
  ]);
  await tick(page, "1K–1.5K");
  await close(page);
  const chip = page.getByRole("button", { name: "Remove 1K–1.5K", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste adds a LoRA role to Dislikes from its own menu @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Dislikes", "Role");
  await tick(page, "Style");
  await close(page);
  const chip = page.getByRole("button", { name: "Remove Style", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste likes one side of a trait at a time @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Likes", "Trait");
  await expect(page.getByRole("menuitemcheckbox")).toHaveText([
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
  const withLoRAs = page.getByRole("menuitemcheckbox", { name: "With LoRAs", exact: true });
  const withoutLoRAs = page.getByRole("menuitemcheckbox", { name: "Without LoRAs", exact: true });
  await tick(page, "With LoRAs");
  await expect(withLoRAs).toHaveAttribute("aria-checked", "true");
  await tick(page, "Without LoRAs");
  await expect(withoutLoRAs).toHaveAttribute("aria-checked", "true");
  await expect(withLoRAs).toHaveAttribute("aria-checked", "false");
  await close(page);
  const chip = page.getByRole("button", { name: "Remove Without LoRAs", exact: true });
  await expect(chip).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove With LoRAs", exact: true })).toBeHidden();
  await chip.click();
  await expect(chip).toBeHidden();
});
