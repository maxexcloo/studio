import { expect, test } from "@playwright/test";

import {
  closeLoras,
  create,
  expandComposer,
  fixtures,
  openLoraChoices,
  pressGenerate,
  profiles,
  renamePreset,
  saveCurrent,
  serveProfiles,
  showLoraStack,
} from "./fixtures";

test("LoRA ratings persist and order the list, search narrows the choices, and Trigger Words reach the generation", async ({
  page,
}) => {
  const state = await fixtures(page);
  await page.route("**/api/loras/info", (route) =>
    route.fulfill({
      json: {
        loras: {
          "detail.safetensors": {
            title: "Detail Slider",
            families: ["test"],
            type: "slider",
            triggers: ["inkbird", "fine detail", "a long exact trigger, with punctuation"],
            sourceUrl: "https://example.com/detail",
            strengthRange: { min: 0.4, max: 1.2, step: 0.05, default: 0.8 },
          },
          "soft-style.safetensors": { title: "Soft Style", families: ["test"], type: "style" },
        },
      },
    }),
  );
  await page.route("**/api/loras/previews", (route) =>
    route.fulfill({ json: { previews: {}, uses: { "soft-style.safetensors": 2 } } }),
  );
  await create(page);
  await openLoraChoices(page);
  const controls = page.getByRole("dialog", { name: "LoRAs", exact: true });
  // Choices apply at once; the popup closes like any other.
  await expect(page.getByRole("button", { name: "Use LoRAs", exact: true })).toHaveCount(0);
  const up = page.getByRole("button", { name: "Like Soft Style", exact: true });
  await up.click();
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Dislike Detail Slider", exact: true }).click();
  await expect
    .poll(() => state.loraLibrary.ratings)
    .toEqual({ "soft-style.safetensors": "liked", "detail.safetensors": "disliked" });
  const choices = page.getByRole("list", { name: "LoRA Choices", exact: true });
  // Liked lead and disliked trail, whatever the alphabet says.
  await expect
    .poll(() =>
      choices
        .getByRole("button", { name: /^(Soft Style|Detail Slider)$/ })
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    )
    .toEqual(["Soft Style", "Detail Slider"]);
  // Sorting by name sets the ratings aside.
  await page.getByRole("button", { name: "Sort LoRAs", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Name A–Z", exact: true }).click();
  await expect
    .poll(() =>
      choices
        .getByRole("button", { name: /^(Soft Style|Detail Slider)$/ })
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    )
    .toEqual(["Detail Slider", "Soft Style"]);
  // Most Used leads with the LoRA the account ran most.
  await page.getByRole("button", { name: "Sort LoRAs", exact: true }).click();
  await expect(page.getByRole("menuitemradio")).toHaveText([
    "Most Used",
    "Least Used",
    "Liked First",
    "Disliked First",
    "Name A–Z",
    "Name Z–A",
  ]);
  await page.getByRole("menuitemradio", { name: "Most Used", exact: true }).click();
  await expect
    .poll(() =>
      choices
        .getByRole("button", { name: /^(Soft Style|Detail Slider)$/ })
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    )
    .toEqual(["Soft Style", "Detail Slider"]);
  for (const sort of ["Least Used", "Disliked First"]) {
    await page.getByRole("button", { name: "Sort LoRAs", exact: true }).click();
    await page.getByRole("menuitemradio", { name: sort, exact: true }).click();
    await expect(
      choices.getByRole("button", { name: /^(Soft Style|Detail Slider)$/ }).first(),
    ).toHaveAccessibleName("Detail Slider");
  }
  await page.getByRole("textbox", { name: "Search LoRAs", exact: true }).fill("inkbird");
  await expect(choices.getByRole("button", { name: "Soft Style", exact: true })).toHaveCount(0);
  const detail = choices.getByRole("button", { name: "Detail Slider", exact: true });
  await detail.click();
  await expect(detail).toHaveAttribute("aria-pressed", "true");
  await showLoraStack(page);
  await expect(
    controls.getByText("Suggested 0.4 to 1.2, default 0.8", { exact: true }),
  ).toBeVisible();
  // Every trigger word starts on; tapping one switches it off.
  const triggers = controls.getByRole("group", {
    name: "Detail Slider Trigger Words",
    exact: true,
  });
  const inkbird = triggers.getByRole("checkbox", { name: "inkbird", exact: true });
  await expect(inkbird).toBeChecked();
  await triggers.getByText("inkbird", { exact: true }).click();
  await expect(inkbird).not.toBeChecked();
  await expect(triggers.getByRole("checkbox", { name: "fine detail", exact: true })).toBeChecked();
  const lastTrigger = triggers.getByRole("checkbox", {
    name: "a long exact trigger, with punctuation",
    exact: true,
  });
  await expect(lastTrigger).toBeChecked();
  await triggers.getByText("a long exact trigger, with punctuation", { exact: true }).click();
  await expect(lastTrigger).not.toBeChecked();
  const row = controls.getByRole("listitem", { name: "loras Detail Slider", exact: true });
  const enabled = row.getByRole("switch", { name: "Enable Detail Slider", exact: true });
  await expect(
    row.getByRole("link", { name: "View Source for Detail Slider", exact: true }),
  ).toHaveAttribute("href", "https://example.com/detail");
  await expect(enabled).toBeChecked();
  await enabled.click();
  await expect(enabled).not.toBeChecked();
  await enabled.click();
  await expect(
    row.getByRole("button", { name: "Remove Detail Slider", exact: true }),
  ).toBeVisible();
  await closeLoras(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A quiet bird");
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.loras).toEqual([
    { name: "detail.safetensors", strength: 0.8, enabled: true, triggers: ["fine detail"] },
  ]);
  await create(page);
  await openLoraChoices(page);
  await expect(up).toHaveAttribute("aria-pressed", "true");
});

test("Escape inside the LoRA picker closes only its innermost layer", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "Phones close the popup with its Close action");
  await fixtures(page);
  await create(page);
  const chip = page.getByRole("button", { name: "Choose LoRAs", exact: true });
  await chip.click();
  const controls = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const choices = controls.getByRole("list", { name: "LoRA Choices", exact: true });
  for (const name of ["Detail Slider", "Soft Style"])
    await choices.getByRole("button", { name, exact: true }).click();
  // A keyboard drag cancels on Escape.
  const handle = controls.getByRole("button", { name: "Drag Soft Style", exact: true });
  await expect(handle).toBeEnabled();
  await handle.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Escape");
  await expect(controls).toBeVisible();
  // An open sort menu closes first.
  const sort = controls.getByRole("button", { name: "Sort LoRAs", exact: true });
  await sort.click();
  await expect(sort).toHaveAttribute("aria-expanded", "true");
  await expect(controls.getByRole("menuitemradio", { name: "Name A–Z" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sort).toHaveAttribute("aria-expanded", "false");
  await expect(controls).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(controls).toBeHidden();
  await expect(chip).toBeFocused();
});

test("The LoRA list starts on the profile's family and filters by family", async ({ page }) => {
  await fixtures(page);
  await serveProfiles(page, [
    {
      ...profiles[0],
      options: {
        ...profiles[0].options,
        loras: [
          "detail.safetensors",
          "soft-style.safetensors",
          "other-detail.safetensors",
          "speed.safetensors",
          "support.safetensors",
        ],
      },
    },
  ]);
  await page.route("**/api/loras/info", (route) =>
    route.fulfill({
      json: {
        loras: {
          "soft-style.safetensors": { title: "Soft Style", families: ["test"], type: "style" },
          "detail.safetensors": { title: "Detail Slider", families: ["test"], type: "slider" },
          "other-detail.safetensors": { title: "Other Detail", families: ["other"] },
          "speed.safetensors": { title: "Speed Adapter", families: ["test"], role: "acceleration" },
          "support.safetensors": {
            title: "Supporting Adapter",
            families: ["test"],
            role: "supporting",
          },
        },
      },
    }),
  );
  await create(page);
  await openLoraChoices(page);
  const choices = page.getByRole("list", { name: "LoRA Choices", exact: true });
  await expect(choices.getByRole("button", { name: "Speed Adapter", exact: true })).toHaveCount(0);
  await expect(
    choices.getByRole("button", { name: "Supporting Adapter", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Filter LoRAs", exact: true })).toHaveCount(0);
  await expect(choices.getByRole("button", { name: "Soft Style", exact: true })).toBeVisible();
  await expect(choices.getByRole("button", { name: "Other Detail", exact: true })).toHaveCount(0);
  const family = page.getByRole("combobox", { name: "Family", exact: true });
  await family.click();
  await page.getByRole("option", { name: "All Families", exact: true }).click();
  await expect(choices.getByRole("button", { name: "Other Detail", exact: true })).toBeVisible();
  await family.click();
  await page.getByRole("option", { name: "Other", exact: true }).click();
  await expect(choices.getByRole("button", { name: "Soft Style", exact: true })).toHaveCount(0);
  await expect(choices.getByRole("button", { name: "Other Detail", exact: true })).toBeDisabled();
});

test("LoRA stack ordering is preserved in submitted inputs", async ({ page }, testInfo) => {
  const state = await fixtures(page);
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("An ordered adapter study");
  await openLoraChoices(page);
  await page.getByRole("button", { name: "Detail Slider", exact: true }).click();
  await page.getByRole("button", { name: "Soft Style", exact: true }).click();
  await showLoraStack(page);
  await expect(page.getByRole("button", { name: "Drag Soft Style", exact: true })).toBeEnabled();
  const earlier = page.getByRole("button", { name: "Move Soft Style Earlier", exact: true });
  await earlier.focus();
  await earlier.press("Enter");
  // Focus stays on the moved LoRA, on the move that is still possible.
  await expect(
    page.getByRole("button", { name: "Move Soft Style Later", exact: true }),
  ).toBeFocused();
  if (!testInfo.project.use.isMobile) {
    const drag = page.getByRole("button", { name: "Drag Detail Slider", exact: true });
    await drag.focus();
    await drag.press("Space");
    await drag.press("ArrowUp");
    await drag.press("Space");
  }
  await closeLoras(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.loras.map((lora: { name: string }) => lora.name)).toEqual(
    testInfo.project.use.isMobile
      ? ["soft-style.safetensors", "detail.safetensors"]
      : ["detail.safetensors", "soft-style.safetensors"],
  );
});

test("An incompatible LoRA stays staged across a reload and runs again on its original model", async ({
  page,
}) => {
  const state = await fixtures(page);
  const fast = {
    ...profiles[2],
    capabilities: { ...profiles[2].capabilities, lora: false },
    options: { ...profiles[2].options, loras: [] },
  };
  await serveProfiles(page, [profiles[0], fast]);
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("An ink bird");
  await openLoraChoices(page);
  await page.getByRole("button", { name: "Detail Slider", exact: true }).click();
  await showLoraStack(page);
  const strength = page.getByRole("textbox", { name: "Detail Slider Strength", exact: true });
  await strength.fill("0.65");
  await closeLoras(page);

  const model = page.getByRole("combobox", { name: "Model", exact: true });
  await model.click();
  await page.getByRole("option", { name: /^Image Fast\b/ }).click();
  const chip = page.getByRole("button", { name: "Choose LoRAs", exact: true });
  await expect(chip).toContainText("1 Unavailable");
  await page.reload();
  await expect(chip).toHaveAccessibleDescription("Unavailable on this model: Detail Slider");
  await chip.click();
  const enabled = page.getByRole("switch", { name: "Enable Detail Slider", exact: true });
  await expect(enabled).toBeDisabled();
  await expect(enabled).not.toBeChecked();
  await expect(strength).toBeDisabled();
  await expect(strength).toHaveValue("0.65");
  await closeLoras(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.loras).toEqual([]);

  await expandComposer(page);
  await model.click();
  await page.getByRole("option", { name: /^Image Quality\b/ }).click();
  await expect(chip).toHaveText("LoRAs");
  await chip.click();
  await expect(enabled).toBeEnabled();
  await expect(enabled).toBeChecked();
  await expect(strength).toHaveValue("0.65");
  await closeLoras(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(2);
  expect(state.jobs[1].input.loras).toEqual([
    { name: "detail.safetensors", strength: 0.65, enabled: true, triggers: true },
  ]);
});

test("LoRAs without a family show under All Families", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/loras/info", (route) =>
    route.fulfill({
      json: {
        loras: {
          "detail.safetensors": {
            title: "Detail Slider",
            families: ["test"],
            strengthRange: { min: 0.2, max: 0.8, step: 0.05 },
          },
          "soft-style.safetensors": { title: "Soft Style", type: "style" },
        },
      },
    }),
  );
  await create(page);
  await openLoraChoices(page);
  const choices = page.getByRole("list", { name: "LoRA Choices", exact: true });
  await expect(choices.getByRole("button", { name: "Detail Slider", exact: true })).toBeVisible();
  await expect(choices.getByRole("button", { name: "Soft Style", exact: true })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Family", exact: true }).click();
  await page.getByRole("option", { name: "All Families", exact: true }).click();
  await expect(choices.getByRole("button", { name: "Soft Style", exact: true })).toBeVisible();
  // Clicking a row adds its LoRA and shows it chosen; the thumbs beside it rate without toggling.
  const row = choices.getByRole("button", { name: "Detail Slider", exact: true });
  await row.click();
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await choices.getByRole("button", { name: "Like Detail Slider", exact: true }).click();
  await expect(row).toHaveAttribute("aria-pressed", "true");
  // Without a published default, a new LoRA starts at 1 kept within its range.
  await showLoraStack(page);
  await expect(
    page.getByRole("textbox", { name: "Detail Slider Strength", exact: true }),
  ).toHaveValue("0.8");
  // A typed strength outside the range says which strengths the LoRA accepts.
  await page.getByRole("textbox", { name: "Detail Slider Strength", exact: true }).fill("1.5");
  await expect(page.getByText("Detail Slider supports strength 0.2 to 0.8.")).toBeVisible();
});

test("Phones open empty LoRA choices directly and reopen a populated stack", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Desktop shows the choices beside the stack");
  const files = Array.from({ length: 30 }, (_, index) => `extra-${index}.safetensors`);
  await fixtures(page);
  await serveProfiles(page, [
    {
      ...profiles[0],
      options: { ...profiles[0].options, loras: ["detail.safetensors", ...files] },
    },
  ]);
  await create(page);
  await page.getByRole("button", { name: "Choose LoRAs", exact: true }).click();
  const stack = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const adding = page.getByRole("dialog", { name: "Add LoRAs", exact: true });
  // The search waits for a tap, so the keyboard stays down.
  const search = adding.getByRole("textbox", { name: "Search LoRAs", exact: true });
  await expect(search).toBeVisible();
  await expect(search).not.toBeFocused();
  // The extra LoRAs list no family, so they show under All Families.
  await adding.getByRole("combobox", { name: "Family", exact: true }).click();
  await page.getByRole("option", { name: "All Families", exact: true }).click();
  // The list scrolls inside itself, keeping the search and the footer in sight.
  await adding.getByRole("button", { name: "Extra 9", exact: true }).scrollIntoViewIfNeeded();
  await expect(search).toBeInViewport();
  await expect(adding.getByRole("button", { name: "Done", exact: true })).toBeInViewport();
  await adding.getByRole("button", { name: "Detail Slider", exact: true }).click();
  await showLoraStack(page);
  // The stack keeps its controls under the sheet's Add LoRAs.
  await expect(
    stack.getByRole("switch", { name: "Enable Detail Slider", exact: true }),
  ).toBeChecked();
  await expect(
    stack.getByRole("textbox", { name: "Detail Slider Strength", exact: true }),
  ).toBeVisible();
  await closeLoras(page);
  await page.getByRole("button", { name: "Choose LoRAs", exact: true }).click();
  await expect(
    stack.getByRole("switch", { name: "Enable Detail Slider", exact: true }),
  ).toBeChecked();
  await expect(adding).toBeHidden();
  // The footer's Add, Clear and Done share one row in that order, Add at the left edge.
  await expect(stack).toHaveCSS("opacity", "1");
  const [add, clear, done] = await stack
    .getByRole("button", { name: /^(Add LoRAs|Clear|Done)$/ })
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { height, right, x, y } = button.getBoundingClientRect();
        return { centre: y + height / 2, right, x };
      }),
    );
  expect(add.x).toBeLessThan(page.viewportSize()!.width / 4);
  expect(add.right).toBeLessThan(clear.x - 40);
  expect(clear.right).toBeLessThanOrEqual(done.x);
  // Centred on one row, within a pixel, as layout rounds to device pixels.
  for (const button of [add, clear])
    expect(Math.abs(button.centre - done.centre)).toBeLessThanOrEqual(1);
  await closeLoras(page);
});

test("The stack's preset field saves, loads and renames LoRA presets, marks edits and keeps names unique", async ({
  page,
}) => {
  const state = await fixtures(page);
  const portrait = [{ name: "detail.safetensors", strength: 0.8, enabled: true }];
  const lorasOnly = { input: { loras: portrait }, parts: ["loras"], family: "test" };
  state.presets.push(
    { id: "portrait", title: "Portrait", savedAt: "2026-11-01T00:00:00.000Z", ...lorasOnly },
    { id: "twin-a", title: "Twin", savedAt: "2026-11-02T00:00:00.000Z", ...lorasOnly },
    { id: "twin-b", title: "Twin", savedAt: "2026-11-03T00:00:00.000Z", ...lorasOnly },
  );
  await create(page);
  await openLoraChoices(page);
  await page.getByRole("button", { name: "Soft Style", exact: true }).click();
  await showLoraStack(page);
  const name = page.getByRole("combobox", { name: "Preset Name", exact: true });
  await expect(name).toHaveValue("");
  await expect(name).toHaveAttribute("placeholder", "Unsaved Preset");
  // Names stay unique: a name in use offers that preset rather than saving another.
  await name.click();
  await name.fill("portrait");
  await expect(page.getByRole("option", { name: /^Save as New Preset/ })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "Portrait", exact: true })).toBeVisible();
  await name.press("Escape");
  await saveCurrent(page, "Soft Look");
  await expect.poll(() => state.presets.length).toBe(4);
  expect(state.presets[3]).toMatchObject({
    title: "Soft Look",
    parts: ["loras"],
    family: "test",
    input: { loras: [{ name: "soft-style.safetensors", enabled: true }] },
  });
  await renamePreset(page, "Soft Look Two");
  await expect.poll(() => state.presets[3].title).toBe("Soft Look Two");
  // Older duplicates show when each was saved.
  await name.click();
  await expect(page.getByRole("option", { name: "Twin", exact: true })).toHaveCount(2);
  await page.getByRole("option", { name: "Portrait", exact: true }).click();
  // The stack matched a saved preset, so loading another asks nothing.
  await expect(page.getByRole("button", { name: "Replace", exact: true })).toHaveCount(0);
  await expect(name).toHaveValue("Portrait");
  const detail = page.getByRole("switch", { name: "Enable Detail Slider", exact: true });
  await expect(detail).toBeChecked();
  await expect(page.getByRole("switch", { name: "Enable Soft Style", exact: true })).toHaveCount(0);
  await detail.uncheck();
  await name.click();
  const update = page.getByRole("option", { name: "Update Preset", exact: true });
  await expect(update).toBeVisible();
  await page.getByRole("option", { name: "Soft Look Two", exact: true }).click();
  await expect(
    page.getByText("Replace the current LoRAs with “Soft Look Two”?", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(name).toHaveValue("Soft Look Two");
  await name.click();
  await expect(update).toHaveCount(0);
  expect(state.presets[0].input.loras).toEqual(portrait);
  expect(state.jobs).toHaveLength(0);
});

test("LoRAs show their Dream keep rate once enough verdicts back it", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/dream/keep-rates", (route) =>
    route.fulfill({
      json: {
        profiles: { "image:test": { kept: 19, total: 30 }, "image:fast": { kept: 3, total: 4 } },
        loras: { "soft-style.safetensors": { kept: 8, total: 10 } },
        tags: {},
      },
    }),
  );
  await create(page);
  await openLoraChoices(page);
  const choices = page.getByRole("list", { name: "LoRA Choices", exact: true });
  await expect(choices.getByRole("listitem").filter({ hasText: "Soft Style" })).toContainText(
    "Kept 80%",
  );
  await expect(
    choices.getByRole("listitem").filter({ hasText: "Detail Slider" }),
  ).not.toContainText("Kept");
});

test("Radiance explains when an adapter may lose rank", async ({ page }) => {
  await fixtures(page);
  await serveProfiles(page, [
    {
      ...profiles[0],
      loraAdapter: "radiance-tags-v1",
      loraBase: { model: "radiance-test", family: "test", accepts: true, maxRank: 16 },
    },
  ]);
  await page.route("**/api/loras/info", (route) =>
    route.fulfill({
      json: {
        loras: {
          "detail.safetensors": { title: "Detail Slider", families: ["test"], rank: 32 },
          "soft-style.safetensors": { title: "Soft Style", families: ["test"], rank: 16 },
        },
      },
    }),
  );
  await create(page);
  await openLoraChoices(page);
  const choices = page.getByRole("list", { name: "LoRA Choices", exact: true });
  const detail = choices.getByRole("listitem").filter({ hasText: "Detail Slider" });
  await expect(detail).toContainText("Rank 32 may reduce to 16");
  const legible = choices.getByRole("listitem").filter({ hasText: "Soft Style" });
  await expect(legible).not.toContainText("may reduce");
  await detail.getByRole("button", { name: "Detail Slider", exact: true }).click();
  await showLoraStack(page);
  const stack = page.getByRole("dialog", { name: "LoRAs", exact: true });
  await expect(stack.getByText("Rank 32 may reduce to 16.", { exact: true })).toBeVisible();
  await expect(stack.getByRole("switch", { name: "Enable Detail Slider" })).toBeChecked();
});
