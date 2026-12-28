import { expect, generate, open, test, unique } from "./fixtures";
import { closeFilters, openFilters } from "./helpers";

test("Filters fold the models Studio no longer offers under Earlier Models @shared", async ({
  page,
  request,
}) => {
  await generate(request, { prompt: unique("A fern") });
  await page.route("**/api/gallery/filters?*", async (route) => {
    const response = await route.fetch();
    const facets = await response.json();
    const gone = Array.from({ length: 13 }, (_, i) => ({
      value: `gone-${i}`,
      count: 1,
      label: `Gone ${i}`,
    }));
    await route.fulfill({ response, json: { ...facets, models: [...facets.models, ...gone] } });
  });
  await open(page, "/images");
  const filters = await openFilters(page);
  const fold = filters.getByRole("button", { name: "Earlier Models (13)", exact: true });
  const chip = filters.getByRole("button", { name: /^Gone 7/ });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(chip).toHaveCount(0);

  await filters.getByRole("textbox", { name: "Search Models", exact: true }).fill("gone 7");
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await closeFilters(filters);

  // A chosen one shows when Filters opens again.
  const again = await openFilters(page);
  await expect(again.getByRole("button", { name: /^Gone 7/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
