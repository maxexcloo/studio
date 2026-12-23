import { expect, isPhone, test, unique } from "./fixtures";
import { closeFilters, pick, pickFilter } from "./helpers";
import { backToTrails, freshTrail, pictures, send, trailList } from "./helpers-iterate";

test("The Iterate list sorts by name and filters, and Use Default restores them @shared", async ({
  page,
}) => {
  const tag = unique("Sorted").replace(/\W/g, "");
  for (const name of [`${tag} apple`, `${tag} banana`]) {
    await freshTrail(page);
    await send(page, name);
    await expect(pictures(page, name)).toHaveCount(1, { timeout: 15_000 });
  }
  if (isPhone(page)) await backToTrails(page);
  const list = trailList(page);
  await list.getByRole("textbox", { name: "Search Iterate", exact: true }).fill(tag);
  const rows = list.locator("[data-trail]").filter({ hasText: tag });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(`${tag} banana`);
  await list.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Name A–Z");
  await expect(rows.first()).toContainText(`${tag} apple`);
  const filters = list.getByRole("button", { name: "Filters", exact: true });
  await filters.click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await pickFilter(panel, "Videos", "Has Videos");
  await closeFilters(panel);
  await expect(list.getByText("No Matches", { exact: true })).toBeVisible();
  await filters.click();
  await panel.getByRole("button", { name: "Use Default", exact: true }).click();
  await closeFilters(panel);
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(`${tag} apple`);
  await list.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Recently Active");
  await expect(rows.first()).toContainText(`${tag} banana`);
});
