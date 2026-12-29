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

/** A list's Add popup, where it is open. */
const popup = (page: Page) => page.getByRole("dialog", { name: /^Add to / });

/** Opens a list's one Add popup at a kind, such as Shape. */
async function addKind(page: Page, name: string, kind: string) {
  await list(page, name)
    .getByRole("button", { name: name === "Never" ? "Add Word" : "Add", exact: true })
    .click();
  await popup(page).getByRole("button", { name: /^Kind/ }).click();
  await page.getByRole("option", { name: kind, exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(0);
}

/** The values the popup lists. */
const values = (page: Page) => popup(page).locator("[data-option]");
const value = (page: Page, name: string) => popup(page).getByRole("button", { name, exact: true });

const close = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(popup(page)).toBeHidden();
};

test("Taste leads with Always and Never, apart from Likes and Dislikes @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/taste");
  await expect(page.getByRole("heading", { level: 3 }).filter({ visible: true })).toContainText([
    "Always",
    "Never",
    "Use Taste In",
    "Likes",
    "Dislikes",
    "Notes",
  ]);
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
  // Off again at once: while it holds, it refuses the other specs' chats, which don't say it.
  await word.click();
  await expect(word).toBeHidden();

  const never = list(page, "Never");
  await addKind(page, "Never", "Shape");
  await value(page, "Portrait").click();
  await close(page);
  const shape = never.getByRole("button", { name: "Remove Portrait", exact: true });
  await expect(shape).toBeVisible();
  // Adding it to Dislikes moves it there: a value sits in one list.
  await addKind(page, "Dislikes", "Shape");
  await value(page, "Portrait").click();
  await close(page);
  await expect(shape).toBeHidden();
  await list(page, "Dislikes")
    .getByRole("button", { name: "Remove Portrait", exact: true })
    .click();
});

test("Taste adds a model to Likes by family and takes it off again @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Likes", "Model");
  // Its search finds a model by its family.
  await popup(page).getByRole("textbox", { name: "Search", exact: true }).fill("sdxl");
  await expect(values(page)).toHaveText(["Fixture Image"]);
  const choice = value(page, "Fixture Image");
  await value(page, "Fixture Image").click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await value(page, "Fixture Image").click();
  await expect(choice).toHaveAttribute("aria-pressed", "false");
  await close(page);
  await expect(
    page.getByRole("button", { name: "Remove Fixture Image", exact: true }),
  ).toBeHidden();
});

test("Taste adds a word to Likes from its Add popup @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await list(page, "Likes").getByRole("button", { name: "Add", exact: true }).click();
  await popup(page).getByRole("button", { name: "Add Word…", exact: true }).click();
  const word = unique("harbour fog");
  const dialog = page.getByRole("dialog", { name: "Add Word to Likes", exact: true });
  await dialog.getByRole("textbox", { name: "Word or Phrase", exact: true }).fill(word);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  const chip = page.getByRole("button", { name: `Remove ${word}`, exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste adds a shape to Dislikes from its Add popup and takes it off again @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Dislikes", "Shape");
  await expect(values(page)).toHaveText(["Landscape", "Portrait", "Square"]);
  await value(page, "Landscape").click();
  await expect(value(page, "Landscape")).toHaveAttribute("aria-pressed", "true");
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
  await expect(values(page)).toHaveText(["Up to 1K", "1K–1.5K", "1.5K–2K", "Over 2K"]);
  await value(page, "1K–1.5K").click();
  await close(page);
  const chip = page.getByRole("button", { name: "Remove 1K–1.5K", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste adds a LoRA role to Dislikes from its Add popup @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Dislikes", "Role");
  await value(page, "Style").click();
  await close(page);
  const chip = page.getByRole("button", { name: "Remove Style", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste likes one side of a trait at a time @shared", async ({ page }) => {
  await open(page, "/dream-settings/taste");
  await addKind(page, "Likes", "Trait");
  await expect(values(page)).toHaveText([
    "Censored",
    "Uncensored",
    "Cloud",
    "Local",
    "Fast",
    "Quality",
    "With LoRAs",
    "Without LoRAs",
  ]);
  // The popup stays open, each pick taking the place of its opposite.
  const withLoRAs = value(page, "With LoRAs");
  const withoutLoRAs = value(page, "Without LoRAs");
  await value(page, "With LoRAs").click();
  await expect(withLoRAs).toHaveAttribute("aria-pressed", "true");
  await value(page, "Without LoRAs").click();
  await expect(withoutLoRAs).toHaveAttribute("aria-pressed", "true");
  await expect(withLoRAs).toHaveAttribute("aria-pressed", "false");
  await close(page);
  const chip = page.getByRole("button", { name: "Remove Without LoRAs", exact: true });
  await expect(chip).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove With LoRAs", exact: true })).toBeHidden();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("A suggestion about a rule names Never, where it lists @shared", async ({ page }) => {
  const suggestion = {
    change: { dislikes: { remove: [{ id: "sea mist", kind: "words", never: true }] }, likes: {} },
    createdAt: 1,
    id: 9801,
    kind: "loosen",
    preview: 3,
    status: "pending",
    title: "Stop Never Including “sea mist”",
    why: "You liked most results with it.",
  };
  await page.route("**/api/plugins/taste/profile", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), suggestions: [suggestion] },
    });
  });
  await open(page, "/dream-settings/suggestions");
  const card = page.getByRole("article").filter({ hasText: "sea mist" });
  await expect(card.getByText("Never", { exact: true })).toBeVisible();
  await expect(card.getByText("Dislikes", { exact: true })).toHaveCount(0);
});

test("Taste lists what was learnt once, with where it came from, and resets as much as is chosen @shared", async ({
  page,
}) => {
  await page.route("**/api/plugins/taste/profile", async (route) => {
    const response = await route.fetch();
    const learnt = {
      disliked: [],
      liked: [{ kind: "words", name: "sea mist", score: 1 }],
      samples: 3,
    };
    const asks = [
      { id: 9901, kind: "want", phrase: "sea mist", count: 4 },
      { id: 9902, kind: "avoid", phrase: "old pier", count: 3 },
    ];
    await route.fulfill({ response, json: { ...(await response.json()), asks, learnt } });
  });
  // Answered here, so the shared account keeps its taste.
  await page.route(/\/api\/plugins\/taste\/(asks\/9902|reset)$/, (route) =>
    route.fulfill({ status: 204 }),
  );
  await open(page, "/dream-settings/taste");
  await expect(list(page, "Leans Towards")).toContainText(
    "Word · Asked 4 Times · Ratings & Creations",
  );
  await expect(list(page, "Leans Away From")).toContainText("Left Out Everywhere · Asked 3 Times");
  const forgotten = page.waitForRequest((r) => r.url().endsWith("/taste/asks/9902"));
  await page.getByRole("button", { name: "More for old pier", exact: true }).click();
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
  await forgotten;

  await page.getByRole("button", { name: "Reset Taste", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Reset Taste", exact: true });
  await expect(dialog.getByRole("radio", { name: "What Studio Learnt" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "Everything" })).toBeVisible();
  const reset = page.waitForRequest((r) => r.url().endsWith("/taste/reset"));
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await reset;
  // The profile is still being reread.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
