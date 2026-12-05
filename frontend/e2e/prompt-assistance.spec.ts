import { expandComposer, expect, finishTyping, test } from "./fixtures";

// The assistant writes through the fake Radiance's chat model, which always gives the same reply.

test("Write Negative fills the negative prompt and its Undo takes it back", async ({ page }) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  const prompt = composer.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("A lighthouse at dawn");
  await finishTyping(page);
  const negative = composer.getByRole("textbox", { name: "Negative Prompt", exact: true });
  await composer.getByRole("button", { name: "Write Negative", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Negative prompt written" }),
  ).toBeVisible();
  await expect(negative).toHaveValue("A deterministic Studio fixture reply.");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(negative).toHaveValue("");
  await expect(prompt).toHaveValue("A lighthouse at dawn");
});
