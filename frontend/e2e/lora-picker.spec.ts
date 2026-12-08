import { type Page } from "@playwright/test";

import {
  expandComposer,
  expect,
  finishTyping,
  generate,
  isPhone,
  test,
  tile,
  unique,
} from "./fixtures";

// Fake Radiance offers one adapter to its image model; Studio spells out its ID.
const lora = "Fixture Adapter";

/** Opens LoRAs with an empty stack: choices beside it on desktop, Add's sheet on phones. */
async function openLoras(page: Page) {
  const composer = await expandComposer(page);
  await composer.getByRole("button", { name: "Choose LoRAs", exact: true }).click();
  const choices = page.getByRole("list", { name: "LoRA Choices", exact: true });
  await expect(choices).toBeVisible();
  return { choices, composer };
}

async function closeLoras(page: Page) {
  if (isPhone(page)) {
    await page.getByRole("button", { name: "Close Add LoRAs", exact: true }).click();
    await page.getByRole("button", { name: "Close LoRAs", exact: true }).click();
  } else await page.keyboard.press("Escape");
}

test("A chosen LoRA joins the stack with its strength and runs with the prompt", async ({
  page,
}) => {
  const prompt = unique("A styled orchard");
  await page.goto("/images");
  const { choices, composer } = await openLoras(page);
  const choice = choices.getByRole("button", { name: lora, exact: true });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  if (isPhone(page))
    await page.getByRole("button", { name: "Close Add LoRAs", exact: true }).click();
  await expect(page.getByRole("switch", { name: `Enable ${lora}`, exact: true })).toBeChecked();
  await expect(page.getByRole("textbox", { name: `${lora} Strength`, exact: true })).toBeVisible();
  if (isPhone(page)) await page.getByRole("button", { name: "Close LoRAs", exact: true }).click();
  else await page.keyboard.press("Escape");
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await finishTyping(page);
  await composer.getByRole("button", { name: "Generate Image", exact: true }).click();
  await expect(tile(page, prompt)).toBeVisible();
});

test("LoRA search narrows the choices and Remove empties the stack", async ({ page }) => {
  await page.goto("/images");
  const { choices } = await openLoras(page);
  const search = page.getByRole("textbox", { name: "Search LoRAs", exact: true });
  await search.fill("no such adapter");
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await search.fill("adapter");
  await choices.getByRole("button", { name: lora, exact: true }).click();
  if (isPhone(page))
    await page.getByRole("button", { name: "Close Add LoRAs", exact: true }).click();
  await page.getByRole("button", { name: `Remove ${lora}`, exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove ${lora}`, exact: true })).toHaveCount(0);
  if (!isPhone(page)) await closeLoras(page);
});

test("The LoRAs chip stays to report a model's LoRA list that failed @shared", async ({ page }) => {
  await page.route(/\/api\/plugins\/library\/loras\?model=/, (route) =>
    route.fulfill({ json: { error: "Radiance is unreachable." }, status: 422 }),
  );
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("button", { name: "Choose LoRAs", exact: true }).click();
  await expect(page.getByRole("alert").getByText("Radiance is unreachable.")).toBeVisible();
});

test("The LoRAs chip holds its place greyed out while the model's list loads @shared", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/plugins\/library\/loras\?model=/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/images");
  const composer = await expandComposer(page);
  const chip = composer.getByRole("button", { name: "Choose LoRAs", exact: true });
  await expect(chip).toBeDisabled();
  release();
  await expect(chip).toBeEnabled();
});

test("A LoRA choice shows how often Dream kept its results @shared", async ({ page }) => {
  await page.route("**/api/plugins/dream/keep-rates", (route) =>
    route.fulfill({
      json: {
        learnt: {},
        loras: [{ decided: 16, kept: 10, name: "fixture-adapter" }],
        profiles: [],
      },
    }),
  );
  await page.goto("/images");
  const { choices } = await openLoras(page);
  await expect(choices.getByRole("button", { name: lora, exact: true })).toContainText("Kept 63%");
});

test("Views sharing the LoRA catalogue load each page once @shared", async ({ page }) => {
  const after: string[] = [];
  // A second, empty page, so the catalogue has a next page to load.
  const catalogue = (url: URL) => url.pathname === "/api/plugins/library/items/loras";
  await page.route(catalogue, async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("after");
    if (cursor) {
      after.push(cursor);
      return route.fulfill({ json: { items: [], nextCursor: "" } });
    }
    const first = await (await route.fetch()).json();
    await route.fulfill({ json: { ...first, nextCursor: "~fixture-cursor" } });
  });
  await page.goto("/images");
  const { choices } = await openLoras(page);
  await expect(choices.getByRole("button", { name: lora, exact: true })).toBeVisible();
  await expect.poll(() => after.length).toBeGreaterThan(0);
  expect(after).toEqual(["~fixture-cursor"]);
});

test("A used LoRA shows its newest result and Most Used sorts by runs @shared", async ({
  page,
  request,
}) => {
  await generate(request, { prompt: unique("A lit orchard"), loras: ["fixture-adapter:1"] });
  await page.goto("/images");
  const { choices } = await openLoras(page);
  await expect(
    choices.getByRole("button", { name: lora, exact: true }).locator("img"),
  ).toHaveAttribute("src", /\/api\/media\/\d+\/thumb$/);
  await page.getByRole("button", { name: "Sort LoRAs", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Most Used", exact: true }).click();
  await expect(choices.getByRole("button").first()).toHaveAccessibleName(lora);
});

test("A LoRA comparison offers strengths across the LoRA's range @shared", async ({ page }) => {
  await page.goto("/images");
  const { choices, composer } = await openLoras(page);
  await choices.getByRole("button", { name: lora, exact: true }).click();
  await closeLoras(page);
  await composer.getByRole("button", { name: "Compare", exact: true }).click();
  const vary = { name: "What to Vary", exact: true };
  await page.getByRole("textbox", vary).or(page.getByRole("combobox", vary)).click();
  await page.getByRole("option", { name: "LoRA", exact: true }).click();
  // Without a range of its own, a LoRA is compared across 0 to 2.
  const strengths = page.getByRole("group", { name: `${lora} Strengths`, exact: true });
  // A chip's checkbox is visually hidden behind its label.
  await expect(strengths.getByRole("checkbox", { name: "2", exact: true })).toBeAttached();
  await expect(strengths.getByText("2", { exact: true })).toBeVisible();
});
