import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { openFilters, pickFilter } from "./helpers";

const library = (page: Page) =>
  page.getByRole("dialog", { name: "Library", exact: true });

/** A section's search field; phones open it from its button first. */
async function search(page: Page, label: string, text: string) {
  const field = page.getByRole("textbox", {
    name: `Search ${label}`,
    exact: true,
  });
  if (isPhone(page) && !(await field.isVisible()))
    await page
      .getByRole("button", { name: `Search ${label}`, exact: true })
      .click();
  await field.fill(text);
}

test("Library opens on its sections and each one has its own address @shared", async ({
  page,
}) => {
  await open(page, "/library");
  const nav = page.getByRole("navigation", {
    name: "Library Sections",
    exact: true,
  });
  await expect(nav).toBeVisible();
  for (const [section, address] of [
    ["Templates", "templates"],
    ["Models", "models"],
    ["LoRAs", "loras"],
    ["Projects", "projects"],
    ["Suggestions", "suggestions"],
    ["Taste", "taste"],
  ] as const) {
    await nav.getByRole("link", { name: section, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/library/${address}$`));
  }
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).not.toHaveURL(/\/library/);
});

test("Models › Guide… opens the guide filed under the model's family @shared", async ({
  page,
}) => {
  await open(page, "/library/models");
  await search(page, "Models", "fixture-image");
  await page
    .getByRole("button", { name: "More for Fixture Image", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Guide…", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New Guide", exact: true });
  await expect(
    editor.getByRole("textbox", { name: "ID", exact: true }),
  ).toHaveValue("sdxl");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
});

test("Models lists a pool once and opens a model's editor @shared", async ({
  page,
}) => {
  await open(page, "/library/models");
  await expect(
    page.getByRole("button", { name: /^More for Fixture Pool/ }),
  ).toHaveCount(1);
  await search(page, "Models", "fixture-image");
  const row = page.getByRole("button", { name: /^Fixture Image SDXL · Image/ });
  await row.click();
  await expect(page.getByRole("dialog", { name: /Model$/ })).toBeVisible();
});

test("Models sorts by name either way and opens Civitai from Import & Export @shared", async ({
  page,
}) => {
  await open(page, "/library/models");
  const names = page.getByRole("button", { name: /^Fixture / });
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page
    .getByRole("menuitemradio", { name: "Name A–Z", exact: true })
    .click();
  const first = await names.first().textContent();
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page
    .getByRole("menuitemradio", { name: "Name Z–A", exact: true })
    .click();
  await expect(names.first()).not.toHaveText(first!);
  await page
    .getByRole("button", { name: "Import & Export", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Civitai", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Browse", exact: true }),
  ).toBeVisible();
});

test("A phone's Library search clears and gives the toolbar back on Cancel", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Phones only");
  await open(page, "/library/models");
  await search(page, "Models", unique("Nothing"));
  await expect(page.getByText("No models match.")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Sort", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("No models match.")).toHaveCount(0);
});

test("LoRAs filters installed, available and outdated @shared", async ({
  page,
}) => {
  await open(page, "/library/loras");
  const panel = await openFilters(page);
  await pickFilter(panel, "Status", "Available");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Remove Available", exact: true }),
  ).toBeVisible();
  await expect(library(page)).toBeVisible();
});

test("LoRAs filters by family, named as its model's card names it @shared", async ({
  page,
}) => {
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const models = await response.json();
    Object.assign(models.data[0], {
      family: "harbour",
      familyName: "Harbour Family",
    });
    await route.fulfill({ response, json: models });
  });
  await page.route(/\/api\/plugins\/library\/items\/loras/, (route) =>
    route.fulfill({
      json: {
        items: ["Harbour Light", "Reef Glow"].map((name, i) => ({
          id: name.toLowerCase().replace(" ", "-"),
          kind: "loras",
          name,
          description: "",
          installed: true,
          uncensored: false,
          version: 1,
          data: { family: i ? "reef" : "harbour" },
        })),
      },
    }),
  );
  await open(page, "/library/loras");
  const reef = page.getByRole("button", {
    name: "More for Reef Glow",
    exact: true,
  });
  await expect(reef).toBeVisible();
  const panel = await openFilters(page);
  await pickFilter(panel, "Family", "Harbour Family");
  await page.keyboard.press("Escape");
  await expect(reef).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "More for Harbour Light", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Remove Harbour Family", exact: true })
    .click();
  await expect(reef).toBeVisible();
});

test("Templates lists a new template and filters it by where it is used @shared", async ({
  page,
}) => {
  const name = unique("Harbour template");
  await open(page, "/library/templates");
  await page.getByRole("button", { name: "New Template", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "New Template",
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog
    .getByRole("textbox", { name: "Instruction", exact: true })
    .fill("Add harbor light.");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await search(page, "Templates", name);
  const row = page.getByRole("button", {
    name: `More for ${name}`,
    exact: true,
  });
  await expect(row).toBeVisible();
  const panel = await openFilters(page);
  await pickFilter(panel, "Used In", "Animate");
  await page.keyboard.press("Escape");
  await expect(row).toHaveCount(0);
  await page
    .getByRole("button", { name: "Remove Animate", exact: true })
    .click();
  await expect(row).toBeVisible();
});

test("A model's editor offers the Rebalance its card lists and saves On as a switch @shared", async ({
  page,
  request,
}) => {
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const models = await response.json();
    for (const m of models.data)
      if (m.id === "fixture-image")
        m.capabilities.rebalance = [false, true, "legacy", "balanced"];
    await route.fulfill({ response, json: models });
  });
  let saved: { data?: { defaults?: unknown } } = {};
  await page.route(
    "**/api/plugins/library/items/models/fixture-image",
    (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      saved = route.request().postDataJSON();
      return route.fulfill({ status: 409, json: { error: "Not saved" } });
    },
  );
  await open(page, "/library/models");
  await page.getByRole("button", { name: /^Fixture Image SDXL/ }).click();
  const editor = page.getByRole("dialog").last();
  await editor.getByRole("button", { name: /Rebalance/ }).click();
  await expect(page.getByRole("option")).toHaveText([
    "Default",
    "Off",
    "On",
    "Legacy",
    "Balanced",
  ]);
  // A run refreshes the models, which leaves the open list be.
  const refreshed = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/models",
  );
  await generate(request, { prompt: unique("A refresh") });
  await refreshed;
  await page.getByRole("option", { name: "On", exact: true }).click();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => saved.data?.defaults)
    .toMatchObject({ rebalance: true });
});

test("Taste adds a model to Likes from a searchable picker and takes it off again @shared", async ({
  page,
}) => {
  await open(page, "/library/taste");
  await page
    .getByRole("button", { name: "Add Model", exact: true })
    .first()
    .click();
  const picker = page.getByRole("dialog", {
    name: "Add Model to Likes",
    exact: true,
  });
  await picker
    .getByRole("textbox", { name: "Search Models", exact: true })
    .fill("Fixture Image");
  const choice = picker.getByRole("button", {
    name: "Fixture Image",
    exact: true,
  });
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
  await open(page, "/library/taste");
  await page
    .getByRole("button", { name: "Add Shape", exact: true })
    .last()
    .click();
  const menu = page.getByRole("menu", {
    name: "Add Shape to Dislikes",
    exact: true,
  });
  await expect(menu.getByRole("menuitemcheckbox")).toHaveText([
    "Square",
    "Landscape",
    "Portrait",
  ]);
  await menu
    .getByRole("menuitemcheckbox", { name: "Landscape", exact: true })
    .click();
  const chip = page.getByRole("button", {
    name: "Remove Landscape",
    exact: true,
  });
  await expect(chip).toBeVisible();
  await expect(
    menu.getByRole("menuitemcheckbox", { name: "Landscape", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste adds a resolution to Likes from its own menu @shared", async ({
  page,
}) => {
  await open(page, "/library/taste");
  await page
    .getByRole("button", { name: "Add Resolution", exact: true })
    .first()
    .click();
  const menu = page.getByRole("menu", {
    name: "Add Resolution to Likes",
    exact: true,
  });
  await expect(menu.getByRole("menuitemcheckbox")).toHaveText([
    "0.5K",
    "1K",
    "1.5K",
    "2K",
    "480p",
    "720p",
    "1080p",
  ]);
  await menu
    .getByRole("menuitemcheckbox", { name: "1.5K", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const chip = page.getByRole("button", { name: "Remove 1.5K", exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
});

test("Taste likes one side of a trait at a time @shared", async ({ page }) => {
  await open(page, "/library/taste");
  await page
    .getByRole("button", { name: "Add Trait", exact: true })
    .first()
    .click();
  const menu = page.getByRole("menu", {
    name: "Add Trait to Likes",
    exact: true,
  });
  await expect(menu.getByRole("menuitemcheckbox")).toHaveText([
    "With LoRAs",
    "Without LoRAs",
    "Local",
    "Cloud",
  ]);
  await menu
    .getByRole("menuitemcheckbox", { name: "With LoRAs", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Remove With LoRAs", exact: true }),
  ).toBeVisible();
  await menu
    .getByRole("menuitemcheckbox", { name: "Without LoRAs", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Remove Without LoRAs", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Remove With LoRAs", exact: true }),
  ).toBeHidden();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Remove Without LoRAs", exact: true })
    .click();
});
