import { expandComposer, expect, finishTyping, test, tile, unique } from "./fixtures";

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

test("The model chip lists Radiance's models for the output", async ({ page }) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("combobox", { name: "Model", exact: true }).click();
  const image = page.getByRole("option", { name: /^Fixture Image/ });
  // The Ready heading names its state; each row gives its family and what it takes.
  await expect(page.getByRole("group", { name: "Ready" })).toContainText("Fixture Image");
  await expect(image).toContainText("SDXL · 4 References · Edit · Inpaint");
  await expect(image.getByText("Ready", { exact: true })).toHaveCount(0);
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
