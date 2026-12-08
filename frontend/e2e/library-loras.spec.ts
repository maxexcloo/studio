import { expect, test, unique } from "./fixtures";

test("Library › LoRAs splits installed LoRAs from the catalogue's others @shared", async ({
  page,
  request,
}) => {
  const name = unique("Catalogue Only");
  const id = name.toLowerCase().replace(/ /g, "-");
  await request.put(`/api/plugins/library/items/loras/${id}`, { data: { name, data: {} } });
  await page.goto("/library#loras");
  const views = page.getByRole("radiogroup", { name: "LoRAs View" });
  const table = page.getByRole("table", { name: "LoRAs" });
  // The fake Radiance's ready model offers its one adapter, which counts as installed.
  await expect(table.getByText("Fixture Adapter")).toBeVisible();
  await expect(table.getByText(name)).toHaveCount(0);
  await views.getByText("Available", { exact: true }).click();
  await expect(table.getByText(name)).toBeVisible();
  await views.getByText("Outdated", { exact: true }).click();
  await expect(page.getByText("No LoRAs.", { exact: true })).toBeVisible();
});

test("Test stages a comparison of a LoRA's strengths in the composer @shared", async ({ page }) => {
  const prompt = unique("A gum tree at dusk");
  await page.goto("/library#loras");
  await page
    .getByRole("row", { name: "Fixture Adapter", exact: true })
    .getByRole("button", { name: "Actions for Fixture Adapter", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Test…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Test / });
  await dialog.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await dialog.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
  // Five strengths and one run without the LoRA.
  await expect(page.getByRole("button", { name: "Compare · 6", exact: true })).toBeVisible();
});
