import { expandComposer, expect, test } from "./fixtures";

// The assistant writes through fake Radiance's chat model, which always gives the same reply.

test("Write Negative fills the negative prompt and its Undo takes it back", async ({ page }) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lighthouse at dawn");
  await page.getByRole("button", { name: "Improve Prompt", exact: true }).click();
  await page.getByRole("menuitem", { name: "Write Negative", exact: true }).click();
  const written = page.getByRole("alert").filter({ hasText: "Negative prompt written" });
  await expect(written).toBeVisible();
  const negative = composer.getByRole("textbox", { name: "Negative Prompt", exact: true });
  if (await negative.isVisible()) await expect(negative).not.toHaveValue("");
  await written.getByRole("button", { name: "Undo", exact: true }).click();
  if (await negative.isVisible()) await expect(negative).toHaveValue("");
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A lighthouse at dawn",
  );
});

test("Improve Prompt waits for a prompt @shared", async ({ page }) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  await expect(composer.getByRole("button", { name: "Improve Prompt", exact: true })).toHaveCount(
    0,
  );
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill("A fern");
  await expect(composer.getByRole("button", { name: "Improve Prompt", exact: true })).toBeVisible();
});
