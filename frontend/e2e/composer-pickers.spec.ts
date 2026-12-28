import type { Page } from "@playwright/test";

import { expect, isPhone, open, test, unique } from "./fixtures";
import { closeFilters, pickFilter, withLoras } from "./helpers";

const chip = (page: Page, name: string | RegExp) =>
  page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name, exact: true });

test("The LoRA picker finds by trigger word and keeps a pick in place, stacked", async ({
  page,
  seeded,
}) => {
  await withLoras(page, seeded);
  await open(page, "/create");
  await chip(page, "LoRAs").click();
  const picker = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const choices = picker.getByRole("list", { name: "LoRA Choices", exact: true });
  await expect(choices.getByRole("listitem")).toHaveCount(3);
  await picker.getByRole("textbox", { name: "Search LoRAs", exact: true }).fill("wet brush");
  const ink = choices.getByRole("button", { name: /^Ink Wash/ });
  await expect(choices.getByRole("listitem")).toHaveCount(1);
  await expect(ink).toContainText("SDXL · Loose brush lines on rough paper.");
  await ink.click();
  await expect(ink).toHaveAttribute("aria-pressed", "true");
  if (isPhone(page)) await picker.getByRole("button", { name: "Stack · 1", exact: true }).click();
  const stack = picker.getByRole("list", { name: "LoRA Stack", exact: true });
  await expect(stack).toContainText("Suggested 0.4 to 1.1, default 0.7 · Loose brush lines");
  await expect(stack.getByRole("slider")).toHaveAttribute("aria-valuemax", "1.1");
  // A typed strength keeps its hundredths and stays within the slider's bounds.
  const strength = stack.getByRole("textbox", { name: "Strength", exact: true });
  await strength.selectText();
  await strength.pressSequentially("0.73");
  await strength.press("Enter");
  await expect(stack.getByRole("slider")).toHaveAttribute("aria-valuenow", "0.73");
  await strength.press("Shift+ArrowUp");
  await expect(strength).toHaveValue("0.83");
  await strength.fill("5");
  await strength.blur();
  await expect(strength).toHaveValue("1.10");
  await expect(stack.getByRole("slider")).toHaveAttribute("aria-valuenow", "1.1");
  if (isPhone(page)) await picker.getByRole("button", { name: "Add LoRAs", exact: true }).click();
  await ink.click();
  await expect(ink).toHaveAttribute("aria-pressed", "false");
});

test("The LoRA picker lists LoRAs not reviewed last, under a heading @shared", async ({
  page,
  seeded,
}) => {
  await withLoras(page, seeded);
  await page.route(/\/api\/library\/items\/loras/, (route) => {
    const items = ["Film Grain", "Ink Wash"].map((name) => ({
      id: name.toLowerCase().replace(" ", "-"),
      kind: "loras",
      name,
      description: "",
      installed: true,
      uncensored: false,
      version: 1,
      reviewed: name === "Ink Wash" ? { by: "", at: 1 } : undefined,
      data: {},
    }));
    return route.fulfill({ json: { items } });
  });
  await open(page, "/create");
  await chip(page, "LoRAs").click();
  const picker = page.getByRole("dialog", { name: "LoRAs", exact: true });
  await expect(picker.getByRole("list", { name: "LoRA Choices", exact: true })).toHaveText(
    /Ink Wash/,
  );
  const last = picker.getByRole("list", { name: "LoRAs Not Reviewed", exact: true });
  const grain = last.getByRole("button", { name: /^Film Grain/ });
  await grain.click();
  await expect(grain).toHaveAttribute("aria-pressed", "true");
  await picker.getByRole("button", { name: "Show in Library", exact: true }).click();
  await expect(page).toHaveURL(/\/administration\/loras\?reviewed=no/);
});

test("A LoRA with no saved strength joins the stack at full strength", async ({ page, seeded }) => {
  await withLoras(page, seeded);
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "film-grain",
            kind: "loras",
            name: "Film Grain",
            installed: true,
            reviewed: { by: "", at: 1 },
            data: {},
          },
        ],
      },
    }),
  );
  await open(page, "/create");
  await chip(page, "LoRAs").click();
  const picker = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const choices = picker.getByRole("list", { name: "LoRA Choices", exact: true });
  await choices.getByRole("button", { name: /^Film Grain/ }).click();
  if (isPhone(page)) await picker.getByRole("button", { name: "Stack · 1", exact: true }).click();
  await expect(picker.getByRole("textbox", { name: "Strength", exact: true })).toHaveValue("1.00");
});

test("A stacked LoRA is replaced by another in its place, and All Off switches the stack off", async ({
  page,
  seeded,
}) => {
  await withLoras(page, seeded);
  await open(page, "/create");
  await chip(page, "LoRAs").click();
  const picker = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const choices = picker.getByRole("list", { name: "LoRA Choices", exact: true });
  await choices.getByRole("button", { name: /^Ink Wash/ }).click();
  await choices.getByRole("button", { name: /^Film Grain/ }).click();
  if (isPhone(page)) await picker.getByRole("button", { name: "Stack · 2", exact: true }).click();
  const stack = picker.getByRole("list", { name: "LoRA Stack", exact: true });
  await stack.getByRole("switch", { name: "Enable Ink Wash", exact: true }).press("Space");
  // The next choice takes the armed LoRA's place, strength and switch; a phone shows the choices for it.
  await stack.getByRole("button", { name: "Replace Ink Wash", exact: true }).click();
  await choices.getByRole("button", { name: /^Soft Light/ }).click();
  await expect(stack.getByRole("button", { name: /^Replace / })).toHaveText([
    "Soft Light",
    "Film Grain",
  ]);
  await expect(
    stack.getByRole("switch", { name: "Enable Soft Light", exact: true }),
  ).not.toBeChecked();
  await picker.getByRole("button", { name: "All Off", exact: true }).click();
  await expect(
    stack.getByRole("switch", { name: "Enable Film Grain", exact: true }),
  ).not.toBeChecked();
  await picker.getByRole("button", { name: "All On", exact: true }).click();
  await expect(stack.getByRole("switch", { name: "Enable Soft Light", exact: true })).toBeChecked();
  // Clear becomes Undo in its place, which puts the stack back.
  await picker.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(stack).toBeHidden();
  await picker.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(stack.getByRole("button", { name: /^Replace / })).toHaveText([
    "Soft Light",
    "Film Grain",
  ]);
});

test("Compare's prompts run without a prompt of the draft's own", async ({ page }) => {
  await open(page, "/create");
  await chip(page, "Compare").click();
  const panel = page.getByRole("dialog", { name: "Compare", exact: true });
  await panel.getByRole("button", { name: /^Vary/ }).click();
  await page.getByRole("option", { name: "Prompt", exact: true }).click();
  await panel
    .getByRole("textbox", { name: "Prompts", exact: true })
    .fill("a lighthouse at dusk\na lighthouse at dawn");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Compare · 2", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/\d+$/);
});

test("Recipes in the LoRA picker puts a recipe's LoRAs alone in place of the draft's", async ({
  page,
  seeded,
}) => {
  await withLoras(page, seeded);
  const [whole, any] = [unique("Washed"), unique("Grainy")];
  const save = (data: object) => page.request.put("/api/library/recipes", { data });
  await save({
    name: whole,
    kind: "image",
    model: "fixture-inpaint",
    settings: {
      loras: [
        { name: "ink-wash", strength: 0.6 },
        { name: "soft-light", strength: 0.3 },
      ],
    },
  });
  // Saved without a model, as every stack was.
  await save({
    name: any,
    kind: "",
    model: "",
    settings: {
      loras: [
        { name: "film-grain", strength: 0.5 },
        { name: "gone", strength: 1 },
      ],
    },
  });
  await open(page, "/create");
  const model = await chip(page, /Fixture/)
    .first()
    .textContent();
  await chip(page, "LoRAs").click();
  const picker = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const stack = picker.getByRole("list", { name: "LoRA Stack", exact: true });
  const adding = picker.getByRole("button", { name: "Add LoRAs", exact: true });
  const openRecipes = () => picker.getByRole("button", { name: "Recipes", exact: true }).click();
  await openRecipes();
  await page.getByRole("menuitem", { name: `More in ${whole}`, exact: true }).click();
  await page.getByRole("menuitem", { name: /^LoRAs Only/ }).click();
  await expect(stack.getByRole("listitem")).toHaveCount(2);
  // On a phone what was applied shows in place of the choices, which hold the menu, and Undo's
  // notice takes the header, with Add LoRAs, until dismissed.
  if (isPhone(page)) {
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await adding.click();
  }
  await openRecipes();
  const row = page.getByRole("menuitem", { name: new RegExp(`^${any}`) }).first();
  await expect(row).toHaveAccessibleDescription("1 of 2 fit this model.");
  await row.click();
  await expect(stack.getByRole("listitem")).toHaveCount(1);
  await expect(stack).toContainText("Film Grain");
  // A phone's sheet covers the chips until it closes.
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(chip(page, /Fixture/).first()).toHaveText(model!);
});

test("Compare's LoRA axis picks several LoRAs, each from its suggested strengths, and names each side by its LoRA", async ({
  page,
  seeded,
}) => {
  await withLoras(page, seeded);
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("a lighthouse at dusk");
  if (isPhone(page)) await page.getByRole("button", { name: "Done", exact: true }).click();
  await chip(page, "Compare").click();
  const panel = page.getByRole("dialog", { name: "Compare", exact: true });
  await panel.getByRole("button", { name: /^Vary/ }).click();
  await page.getByRole("option", { name: "LoRA", exact: true }).click();
  const choices = panel.getByRole("list", { name: "LoRA Choices", exact: true });
  // Hidden and speed LoRAs stay out, as in the LoRAs picker.
  await expect(
    choices.getByRole("button", { name: /^(Film Grain|Ink Wash|Soft Light)/ }),
  ).toHaveCount(3);
  await expect(choices.getByRole("button", { name: /^(Hidden Helper|Turbo Steps)/ })).toHaveCount(
    0,
  );
  await choices.getByRole("button", { name: /^Ink Wash/ }).click();
  // As the LoRAs picker, the choices sit beside the strengths, and a phone shows one at a time.
  if (isPhone(page))
    await panel.getByRole("button", { name: "Strengths · 1", exact: true }).click();
  const strengths = panel.getByRole("group", { name: "Ink Wash Strengths", exact: true });
  const remove = strengths.getByRole("button", { name: /^Remove / });
  // Five across Ink Wash's suggested 0.4 to 1.1.
  await expect(remove).toHaveCount(5);
  await expect(remove.first()).toHaveAccessibleName("Remove 0.4");
  await expect(remove.last()).toHaveAccessibleName("Remove 1.1");
  await strengths.getByRole("button", { name: "Remove 0.4", exact: true }).click();
  await strengths.getByRole("textbox", { name: "Add Strength", exact: true }).fill("1.5");
  await strengths.getByRole("textbox", { name: "Add Strength", exact: true }).press("Enter");
  await expect(remove.last()).toHaveAccessibleName("Remove 1.5");
  // A second LoRA runs alone at its own strengths beside the first.
  if (isPhone(page)) await panel.getByRole("button", { name: "Add LoRAs", exact: true }).click();
  await choices.getByRole("button", { name: /^Film Grain/ }).click();
  if (isPhone(page))
    await panel.getByRole("button", { name: "Strengths · 2", exact: true }).click();
  await expect(
    panel
      .getByRole("group", { name: "Film Grain Strengths", exact: true })
      .getByRole("button", { name: /^Remove / }),
  ).toHaveCount(4);
  await panel.getByRole("switch", { name: "Include Without", exact: true }).click({ force: true });
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "Compare · 10", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/\d+$/);
  await expect(page.getByRole("region", { name: "Without", exact: true })).toBeAttached();
  await expect(page.getByRole("region", { name: "1.5 · Ink Wash", exact: true })).toBeAttached();
  await expect(page.getByRole("region", { name: "1 · Film Grain", exact: true })).toBeAttached();
  // A phone's composer closes itself a moment after a send, which leaves Compare open.
  await page.waitForTimeout(1000);
  await expect(page).toHaveURL(/\/compare\/\d+$/);
});

test("The LoRA picker's Filters open over it, and closing them leaves it open", async ({
  page,
  seeded,
}) => {
  await withLoras(page, seeded);
  await open(page, "/create");
  await chip(page, "LoRAs").click();
  const picker = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const choices = picker.getByRole("list", { name: "LoRA Choices", exact: true });
  await expect(choices.getByRole("listitem")).toHaveCount(3);
  const filters = picker.getByRole("button", { name: "Filters", exact: true });
  await filters.click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await pickFilter(panel, "Family", "Flux");
  await closeFilters(panel);
  await expect(picker).toBeVisible();
  await expect(filters).toContainText("1");
  await expect(choices.getByRole("listitem")).toHaveCount(1);
  await filters.click();
  await panel.getByRole("button", { name: "Use Default", exact: true }).click();
  await closeFilters(panel);
  await expect(choices.getByRole("listitem")).toHaveCount(3);
});

test("A size applies from its tier's list, and Use Default applies only while one is set", async ({
  page,
}) => {
  await open(page, "/create");
  const size = chip(page, "Size & Aspect");
  await size.click();
  const picker = page.getByRole("dialog", { name: "Size & Aspect", exact: true });
  const reset = picker.getByRole("button", { name: "Use Default", exact: true });
  await expect(picker.getByRole("button", { name: /^1:1/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(reset).toBeDisabled();
  await picker.getByRole("button", { name: /^16:9/ }).click();
  await expect(picker).toBeHidden();
  await size.click();
  await expect(picker.getByRole("button", { name: /^16:9/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await picker.getByRole("radio", { name: "Custom", exact: true }).check({ force: true });
  await picker.getByRole("textbox", { name: "Width", exact: true }).fill("640");
  const height = picker.getByRole("textbox", { name: "Height", exact: true });
  await height.fill("640");
  await expect(reset).toBeEnabled();
  // Up and Down step by the model's multiple, further with Shift.
  await height.press("ArrowUp");
  await expect(height).toHaveValue("656");
  await height.press("Shift+ArrowDown");
  await expect(height).toHaveValue("496");
  await reset.click();
  await expect(reset).toBeDisabled();
});

test("Every resolution tier can be picked and left again", async ({ page }) => {
  await open(page, "/create");
  await chip(page, "Size & Aspect").click();
  const picker = page.getByRole("dialog", { name: "Size & Aspect", exact: true });
  const tier = (name: string) => picker.getByRole("radio", { name, exact: true });
  const square = picker.getByRole("button", { name: /^1:1/ });
  for (const [name, size] of [
    ["1.5K", "1456 × 1456"],
    ["1K", "1024 × 1024"],
    ["2K", "2048 × 2048"],
    ["1.5K", "1456 × 1456"],
    ["2K", "2048 × 2048"],
    ["1K", "1024 × 1024"],
  ]) {
    await picker.getByText(name!, { exact: true }).click();
    await expect(tier(name!)).toBeChecked();
    await expect(square).toContainText(size!);
  }
});

test("A tap anywhere on a resolution tier picks it on a phone", async ({ page }) => {
  test.skip(!isPhone(page), "Taps are a phone's");
  await open(page, "/create");
  const size = chip(page, "Size & Aspect");
  await size.tap();
  const picker = page.getByRole("dialog", { name: "Size & Aspect", exact: true });
  const tiers = picker.getByRole("radiogroup", { name: "Resolution", exact: true });
  for (const name of ["1.5K", "1K", "2K", "1.5K", "1K"]) {
    // Its corner, away from the label's text.
    await tiers
      .getByRole("group")
      .filter({ hasText: new RegExp(`^${name.replace(".", "\\.")}$`) })
      .tap({ position: { x: 4, y: 4 } });
    await expect(tiers.getByRole("radio", { name, exact: true })).toBeChecked();
  }
  await picker.getByRole("button", { name: /^1:1/ }).tap();
  await expect(size).toContainText("1:1 · 1K");
});

test("A phone sheet's body scrolls naturally and pulls down to dismiss from the top", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Bottom sheets are a phone layout");
  await open(page, "/create");
  await chip(page, "AI Tools").click();
  const sheet = page.getByRole("dialog", { name: "AI Tools", exact: true });
  const body = sheet.getByRole("button", { name: "Check Prompt First", exact: true });
  await expect(body).toBeVisible();
  // Scrolling down into the body is left to native scroll; pulling down from the top drags the sheet.
  const { scrolled, pulled } = await body.evaluate((el) => {
    const run = (ys: number[]) => {
      const send = (type: string, y: number) => {
        const e = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(e, { touches: [{ clientX: 100, clientY: y }] });
        el.dispatchEvent(e);
        return e.defaultPrevented;
      };
      send("touchstart", 200);
      const cancelled = ys.some((y) => send("touchmove", y));
      el.dispatchEvent(new Event("touchend", { bubbles: true, cancelable: true }));
      return cancelled;
    };
    return { scrolled: run([180, 140, 100]), pulled: run([220, 260, 320]) };
  });
  expect(scrolled).toBe(false);
  expect(pulled).toBe(true);
});

test("Enhance's add-ons tick on top of its level and go with the run @shared", async ({ page }) => {
  await open(page, "/create");
  await chip(page, "AI Tools").click();
  const tools = page.getByRole("dialog", { name: "AI Tools", exact: true });
  await expect(tools.getByRole("button", { name: /^Follow Guides/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Fix Issues is an add-on now, never a level.
  const fix = tools.getByRole("button", { name: /^Fix Issues/ });
  await expect(fix).toHaveCount(1);
  await fix.click();
  await expect(fix).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("a gum tree");
  // With Check Prompt on the writer previews the rewrite first.
  const sent = page.waitForRequest(
    (r) => r.url().endsWith("/api/plugins/chat/assistant") && r.method() === "POST",
  );
  await page.getByRole("button", { name: "Generate Image", exact: true }).click();
  const body = (await sent).postDataJSON();
  expect([body.templateId, body.addOns]).toEqual(["off", ["guides", "improve:fix"]]);
});

test("Undo after a template with its own shape puts the size back with the prompt @shared", async ({
  page,
}) => {
  await page.route("**/api/plugins/chat/assistant", (route) => {
    const { action, templateId } = route.request().postDataJSON();
    if (action !== "ask-change") return route.fulfill({ json: {} });
    expect(templateId).toBe("change:paparazzi");
    return route.fulfill({
      json: { size: "768x1360", patch: { prompt: "a gum tree by flash", seed: 7 } },
    });
  });
  // With Check Prompt First on, the change waits to be read.
  await page.route("**/api/preferences", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), reviewFirst: true } });
  });
  await open(page, "/create");
  const size = chip(page, "Size & Aspect");
  await size.click();
  await page
    .getByRole("dialog", { name: "Size & Aspect", exact: true })
    .getByRole("button", { name: /^16:9/ })
    .click();
  const chosen = (await size.textContent())!;
  expect(chosen).toContain("16:9");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("a gum tree");
  await chip(page, "AI Tools").click();
  const tools = page.getByRole("dialog", { name: "AI Tools", exact: true });
  await tools.getByText("Social & Creative", { exact: true }).click();
  await tools.getByRole("button", { name: /^Paparazzi/ }).click();
  await expect(prompt).toHaveValue("a gum tree by flash");
  await expect(size).toContainText("9:16");
  await page
    .getByRole("status")
    .filter({ hasText: "+ by flash" })
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(prompt).toHaveValue("a gum tree");
  await expect(size).toHaveText(chosen);
});
