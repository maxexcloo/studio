import { expandComposer, expect, finishTyping, isPhone, test, tile, unique } from "./fixtures";

test("The composer's draft survives a reload", async ({ page }) => {
  const prompt = unique("A quiet harbour");
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await finishTyping(page);
  await page.reload();
  const reopened = await expandComposer(page);
  await expect(reopened.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
});

test("Images and Videos keep independent prompts", async ({ page }) => {
  await page.goto("/images");
  let composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill("A still life");
  await finishTyping(page);
  await page.goto("/videos");
  composer = await expandComposer(page);
  const prompt = composer.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveValue("");
  await prompt.fill("A slow pan");
  await finishTyping(page);
  await page.goto("/images");
  composer = await expandComposer(page);
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A still life",
  );
});

test("An empty prompt holds Generate back and Clear's Undo restores the draft", async ({
  page,
}) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  const generate = composer.getByRole("button", { name: "Generate Image", exact: true });
  await expect(generate).toHaveAttribute("aria-disabled", "true");
  const prompt = composer.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("A paper crane");
  await finishTyping(page);
  await expect(generate).not.toHaveAttribute("aria-disabled", "true");
  await composer.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(prompt).toHaveValue("");
  await composer.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(prompt).toHaveValue("A paper crane");
});

test("The model chip lists Radiance's models for the output by family", async ({ page }) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("combobox", { name: "Model", exact: true }).click();
  const image = page.getByRole("option", { name: /^Fixture Image/ });
  // A Library model sits under its family's heading, giving what it takes.
  await expect(page.getByRole("group", { name: "SDXL" })).toContainText("Fixture Image");
  await expect(image).toContainText("4 References · Edit");
  await expect(image.getByText("Ready", { exact: true })).toHaveCount(0);
  // A build no Library record names sits under Other.
  await expect(page.getByRole("group", { name: "Other" })).toContainText("Fixture Inpaint");
  await expect(page.getByRole("option", { name: /^Fixture Inpaint/ })).toContainText("Build ·");
  // Video models belong to the Videos composer.
  await expect(page.getByRole("option", { name: /^Fixture Video/ })).toHaveCount(0);
  await page.getByRole("option", { name: /^Fixture Image/ }).click();
  await expect(composer.getByRole("combobox", { name: "Model", exact: true })).toContainText(
    "Fixture Image",
  );
});

test("Count queues several images from one prompt", async ({ page }) => {
  const prompt = unique("A row of teacups");
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await finishTyping(page);
  await composer.getByRole("combobox", { name: "Count", exact: true }).click();
  await page.getByRole("option", { name: "2 Images", exact: true }).click();
  await composer.getByRole("button", { name: "Generate Images", exact: true }).click();
  await expect(tile(page, prompt)).toHaveCount(2);
});

test("A model's card limits its references and sizes @shared", async ({ page }) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("combobox", { name: "Model", exact: true }).click();
  // The fake Radiance's inpainting model takes two references and makes at most 256 × 256.
  const inpaint = page.getByRole("option", { name: /^Fixture Inpaint/ });
  await expect(inpaint).toContainText("2 References · Edit · Inpaint · 256 px");
  await inpaint.click();
  await composer.getByRole("button", { name: "Aspect", exact: true }).click();
  const presets = page.getByRole("group", { name: "Aspect Presets" });
  await expect(presets.getByRole("button", { name: /^1:1/ })).toBeDisabled();
});

test("Transparent Background shows only for a model whose card says it makes one @shared", async ({
  page,
}) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  const transparent = (model: RegExp) =>
    test.step(`${model}`, async () => {
      await composer.getByRole("combobox", { name: "Model", exact: true }).click();
      await page.getByRole("option", { name: model }).click();
      await composer.getByRole("button", { name: "Settings", exact: true }).click();
      const toggle = page.getByRole("switch", { name: "Transparent Background" });
      await expect(page.getByLabel("Seed", { exact: true })).toBeVisible();
      const count = await toggle.count();
      await page.keyboard.press("Escape");
      return count;
    });
  // The fake Radiance's inpainting card says image_transparent; its plain image card doesn't.
  expect(await transparent(/^Fixture Inpaint/)).toBe(1);
  expect(await transparent(/^Fixture Image/)).toBe(0);
});

test("A video's Size & Aspect offers aspects at each resolution @shared", async ({ page }) => {
  await page.goto("/videos");
  const composer = await expandComposer(page);
  const chip = composer.getByRole("button", { name: "Aspect", exact: true });
  // The model's own size reads Auto, and the popup opens on 720p.
  await expect(chip).toHaveText("Auto");
  await chip.click();
  await expect(page.getByRole("radio", { name: "720p", exact: true })).toBeChecked();
  await page
    .getByRole("group", { name: "Aspect Presets" })
    .getByRole("button", { name: /^9:16/ })
    .click();
  await expect(chip).toHaveText("9:16 · 720p");
});

test("A queued run shows among the gallery's media before it starts @shared", async ({ page }) => {
  const prompt = unique("A waiting kettle");
  // The fake Radiance finishes at once, so the queue's list also holds a run still waiting.
  await page.route(/\/api\/jobs\?.*status=/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items?: object[] };
    const at = Date.now();
    const waiting = {
      ...{ createdAt: at, updatedAt: at, groupId: 0, id: 2 ** 31 - 1, kind: "image" },
      ...{ model: "fixture-image", origin: "composer", progress: 0, prompt, queuePosition: 1 },
      ...{ resultIds: null, retryable: false, status: "queued" },
    };
    await route.fulfill({ response, json: { ...body, items: [waiting, ...(body.items ?? [])] } });
  });
  await page.goto("/images");
  await expect(
    page.getByRole("button", { name: `Unfinished image: ${prompt}`, exact: true }),
  ).toBeVisible();
});

test("Generate on a phone closes the sheet back to the prompt and shows the result", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Desktop keeps the composer open for the next prompt.");
  const prompt = unique("A ceramic mug");
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await finishTyping(page);
  await composer.getByRole("button", { name: "Generate Image", exact: true }).click();
  await expect(composer).toBeHidden();
  await expect(page.locator("[data-composer-prompt]")).toHaveValue(prompt);
  await expect(tile(page, prompt)).toBeVisible();
});
