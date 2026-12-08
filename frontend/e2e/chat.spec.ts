import { expect, test } from "./fixtures";

test("Chat lists each model once by its readable name @shared", async ({ page }) => {
  // The fake Radiance lists a chat/ alias beside its chat model, as Radiance does.
  await page.goto("/chat");
  const chip = page.getByRole("combobox", { name: "Model", exact: true });
  await expect(chip).toContainText("Fixture Chat");
  await chip.click();
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("option", { name: "Fixture Chat" })).toBeVisible();
});
