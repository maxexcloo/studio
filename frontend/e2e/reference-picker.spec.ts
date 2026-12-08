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

/**
 * Opens References with an empty stack: its choices sit beside the stack on desktop, while phones
 * open straight onto Add's own sheet.
 */
async function openReferenceChoices(page: Page) {
  const composer = await expandComposer(page);
  await composer.getByRole("button", { name: "Choose References", exact: true }).click();
  const choices = page.getByRole("region", { name: "Reference Choices", exact: true });
  await expect(choices).toBeVisible();
  return { composer, choices };
}

/** Finds a gallery picture by its title in the choices' own search. */
async function choose(page: Page, title: string) {
  const choices = page.getByRole("region", { name: "Reference Choices", exact: true });
  await choices.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(title);
  // The search settles to the one match before it is chosen, so the list doesn't change under it.
  await expect(choices.getByRole("listitem")).toHaveCount(1);
  await choices.getByRole("button", { name: `Use reference: ${title}`, exact: true }).click();
}

/** Closes the References popup or sheets back to the composer. */
async function closeReferences(page: Page) {
  if (isPhone(page)) {
    await page.getByRole("button", { name: "Close Add References", exact: true }).click();
    await page.getByRole("button", { name: "Close References", exact: true }).click();
  } else await page.keyboard.press("Escape");
}

test("A gallery picture as a reference turns Generate into Edit Image", async ({
  page,
  request,
}) => {
  const source = unique("A reference vase");
  const prompt = unique("The vase in blue");
  await generate(request, { prompt: source });
  await page.goto("/images");
  const { composer, choices } = await openReferenceChoices(page);
  await choose(page, source);
  await expect(
    choices.getByRole("button", { name: `Remove reference: ${source}`, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await closeReferences(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await finishTyping(page);
  await composer.getByRole("button", { name: "Edit Image", exact: true }).click();
  await expect(tile(page, prompt)).toBeVisible();
});

test("Several references fill the stack in order and each removes alone", async ({
  page,
  request,
}) => {
  const first = unique("A first stone");
  const second = unique("A second stone");
  await generate(request, { prompt: first });
  await generate(request, { prompt: second });
  await page.goto("/images");
  const { choices } = await openReferenceChoices(page);
  await choose(page, first);
  await choose(page, second);
  const stack = page.getByRole("region", { name: "Reference Stack", exact: true });
  if (isPhone(page))
    await page.getByRole("button", { name: "Close Add References", exact: true }).click();
  await expect(stack.getByRole("button", { name: /^Remove / })).toHaveCount(2);
  await stack
    .getByRole("button", { name: /^Remove / })
    .first()
    .click();
  await expect(stack.getByRole("button", { name: /^Remove / })).toHaveCount(1);
  if (isPhone(page))
    await page.getByRole("button", { name: "Add References", exact: true }).click();
  await choices.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(second);
  await expect(
    choices.getByRole("button", { name: `Remove reference: ${second}`, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("Clearing References returns Generate to Generate Image", async ({ page, request }) => {
  const source = unique("A cleared shell");
  await generate(request, { prompt: source });
  await page.goto("/images");
  const { composer } = await openReferenceChoices(page);
  await choose(page, source);
  const references = page.getByRole("dialog", { name: "References", exact: true });
  if (isPhone(page))
    await page.getByRole("button", { name: "Close Add References", exact: true }).click();
  await references.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(
    references
      .getByRole("region", { name: "Reference Stack", exact: true })
      .getByRole("button", { name: /^Remove / }),
  ).toHaveCount(0);
  if (isPhone(page))
    await page.getByRole("button", { name: "Close References", exact: true }).click();
  else await page.keyboard.press("Escape");
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill("A bare table");
  await finishTyping(page);
  await expect(composer.getByRole("button", { name: "Generate Image", exact: true })).toBeVisible();
});

test("The References gallery takes the gallery's filters @shared", async ({ page, request }) => {
  const words = unique("A filtered shell");
  const [liked] = (await generate(request, { prompt: `${words} liked` })).results;
  await generate(request, { prompt: `${words} unrated` });
  const rated = await request.put(`/api/media/${liked}/verdict`, { data: { verdict: "like" } });
  expect(rated.ok()).toBe(true);
  await page.goto("/images");
  const { choices } = await openReferenceChoices(page);
  await choices.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(words);
  await expect(choices.getByRole("listitem")).toHaveCount(2);
  await choices.getByRole("button", { name: "Filter Gallery", exact: true }).click();
  await page
    .getByRole("radiogroup", { name: "Rating", exact: true })
    .getByText("Liked", { exact: true })
    .click();
  await expect(choices.getByRole("listitem")).toHaveCount(1);
  await expect(
    choices.getByRole("button", { name: `Use reference: ${words} liked`, exact: true }),
  ).toBeVisible();
});
