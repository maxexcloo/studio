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
