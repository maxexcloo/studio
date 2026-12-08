import { expandComposer, expect, finishTyping, generate, test, unique } from "./fixtures";

test("Recent counts a prompt's runs and likes one not yet run @shared", async ({
  page,
  request,
}) => {
  const ran = unique("A quiet harbour");
  await generate(request, { prompt: ran });
  await generate(request, { prompt: ` ${ran.toUpperCase()}` });
  const unsent = unique("A windy cliff");
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(unsent);
  await finishTyping(page);
  await composer.getByRole("button", { name: "Recent", exact: true }).click();
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  const search = recent.getByRole("textbox", { name: "Search Prompt History", exact: true });
  await search.fill(ran);
  await expect(recent.getByRole("option")).toHaveCount(1);
  await expect(recent.getByRole("option")).toContainText("2 Uses");
  await recent.getByRole("button", { name: "Like Current", exact: true }).click();
  await search.fill(unsent);
  await expect(recent.getByRole("option", { name: `Use Prompt: ${unsent}` })).toContainText(
    "Liked",
  );
});

test("The negative prompt keeps its own Recent @shared", async ({ page, request }) => {
  const negative = unique("lens flare");
  await generate(request, { prompt: unique("A pier at noon"), negative_prompt: negative });
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill("A pier at dusk");
  await finishTyping(page);
  // The model reads a negative prompt only with guidance above 1.
  await composer.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("textbox", { name: "Guidance", exact: true }).fill("4");
  await page.keyboard.press("Escape");
  await composer.getByRole("button", { name: "AI for Negative Prompt", exact: true }).click();
  await page.getByRole("menuitem", { name: "Recent", exact: true }).click();
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  await recent.getByRole("textbox", { name: "Search Prompt History", exact: true }).fill(negative);
  await recent.getByRole("option", { name: `Use Prompt: ${negative}`, exact: true }).click();
  await expect(composer.getByRole("textbox", { name: "Negative Prompt", exact: true })).toHaveValue(
    negative,
  );
});
