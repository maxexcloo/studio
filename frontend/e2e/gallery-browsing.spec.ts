import {
  chooseView,
  expect,
  generate,
  isPhone,
  test,
  tile,
  unique,
  viewer,
  withActiveFilters,
} from "./fixtures";

test("Search narrows the gallery to matching prompts", async ({ page, request }) => {
  const fox = unique("A copper fox");
  const owl = unique("A paper owl");
  await generate(request, { prompt: fox });
  await generate(request, { prompt: owl });
  await page.goto("/images");
  await expect(tile(page, fox)).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search Gallery", exact: true });
  if (isPhone(page))
    await page.getByRole("button", { name: "Search Gallery", exact: true }).click();
  await search.fill(fox);
  await expect(tile(page, fox)).toBeVisible();
  await expect(tile(page, owl)).toBeHidden();
  await search.fill("");
  await expect(tile(page, owl)).toBeVisible();
});

test("Like in the viewer, then the Liked filter keeps only liked items", async ({
  page,
  request,
}) => {
  const liked = unique("A liked meadow");
  const other = unique("An unrated meadow");
  await generate(request, { prompt: liked });
  await generate(request, { prompt: other });
  await page.goto("/images");
  await tile(page, liked).click();
  const like = viewer(page).getByRole("button", { name: "Like", exact: true });
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await viewer(page).getByRole("button", { name: "Close Generation", exact: true }).click();

  await page.getByRole("button", { name: "Gallery Filters", exact: true }).click();
  const filter = page.getByRole("dialog", { name: "Filter", exact: true });
  await filter
    .getByRole("radiogroup", { name: "Rating" })
    .getByText("Liked", { exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(tile(page, liked)).toBeVisible();
  await expect(tile(page, other)).toBeHidden();
  await withActiveFilters(page, (chips) =>
    chips.getByRole("button", { name: "Remove Liked Filter", exact: true }).click(),
  );
  await expect(tile(page, other)).toBeVisible();
});

test("Dislike hides an item at once and Undo brings it back", async ({ page, request }) => {
  const prompt = unique("A disliked pier");
  await generate(request, { prompt });
  await page.goto("/images");
  await tile(page, prompt).click();
  // Dislike ▾ opens its reasons, led by plain Dislike.
  await viewer(page).getByRole("button", { name: "Dislike", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Dislike", exact: true }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  if (await viewer(page).isVisible())
    await viewer(page).getByRole("button", { name: "Close Generation", exact: true }).click();
  await expect(tile(page, prompt)).toBeVisible();
});

test("The viewer steps to the next item with the arrow key and back @shared", async ({
  page,
  request,
}) => {
  const older = unique("An older dune");
  const newer = unique("A newer dune");
  await generate(request, { prompt: older });
  await generate(request, { prompt: newer });
  await page.goto("/images");
  await tile(page, newer).click();
  await expect(
    viewer(page).getByRole("button", { name: "Generation Details", exact: true }),
  ).toBeFocused();
  const url = page.url();
  await page.keyboard.press("ArrowRight");
  await expect(page).not.toHaveURL(url);
  await viewer(page).getByRole("button", { name: "Previous Generation", exact: true }).click();
  await expect(page).toHaveURL(url);
});

test("Select Items deletes a selection to Trash", async ({ page, request }) => {
  const first = unique("A selected shell");
  const second = unique("A selected stone");
  await generate(request, { prompt: first });
  await generate(request, { prompt: second });
  await page.goto("/images");
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: `Select image: ${first}`, exact: true }).click();
  await page.getByRole("button", { name: `Select image: ${second}`, exact: true }).click();
  const bar = page.getByRole("group", { name: "Selected Item Actions", exact: true });
  await expect(page.getByRole("status").filter({ hasText: "2 Selected" })).toBeVisible();
  await bar.getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete", exact: true });
  await expect(confirm).toContainText("You can restore items from Trash.");
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(tile(page, first)).toBeHidden();
  await expect(tile(page, second)).toBeHidden();
});

test("Select All downloads every matching item as one ZIP @shared", async ({ page, request }) => {
  const prompt = unique("An exported pebble");
  await generate(request, { prompt, count: 2 });
  await page.goto("/images");
  await page.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(prompt);
  await expect(tile(page, prompt)).toHaveCount(2);
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: "Select All", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "2 Selected" })).toBeVisible();
  const download = page.waitForEvent("download");
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Download", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe("Studio Export.zip");
});

test("Export Gallery downloads everything the view matches as one ZIP", async ({
  page,
  request,
}) => {
  const prompt = unique("An exported pebble");
  await generate(request, { prompt, count: 2 });
  await page.goto("/images");
  if (isPhone(page))
    await page.getByRole("button", { name: "Search Gallery", exact: true }).click();
  await page.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(prompt);
  await expect(tile(page, prompt)).toHaveCount(2);
  await chooseView(page, "Export Gallery…");
  const dialog = page.getByRole("dialog", { name: "Export Gallery", exact: true });
  await expect(dialog).toContainText("Download 2 images matching this view as one ZIP");
  const download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Export", exact: true }).click();
  // WebKit reports the name with underscores for its spaces.
  expect((await download).suggestedFilename()).toMatch(/^Studio[ _]Images[ _][\d-]+\.zip$/);
  await expect(dialog).toBeHidden();
});

test("The viewer counts every matching item, not only those loaded @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A counted shell");
  await generate(request, { prompt, count: 3 });
  // Pages of two, so the gallery has loaded fewer items than match.
  await page.route(/\/api\/media\?/, (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await page.goto("/images");
  await page.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(prompt);
  await tile(page, prompt).first().click();
  await expect(viewer(page).getByText("1 / 3", { exact: true })).toBeVisible();
});

test("New results at the top of the gallery land in view", async ({ page, request }) => {
  const prompt = unique("An arriving kite");
  await page.goto("/images");
  // Without days between them, a row of new results moves every tile below it.
  await page.getByRole("button", { name: "Sort Gallery", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Disliked First", exact: true }).click();
  await expect(page.locator("[data-gallery-view] [data-media-id]").first()).toBeVisible();
  await generate(request, { prompt, count: 6 });
  await expect(tile(page, prompt).first()).toBeInViewport();
  await expect(page.getByRole("button", { name: "New Results", exact: true })).toBeHidden();
});

test("The filter names LoRAs by their catalogue entry @shared", async ({ page, request }) => {
  const file = `${unique("qa-lora").replace(" ", "-")}.safetensors`;
  const name = unique("Canon UltraReal");
  await request.put(`/api/plugins/library/items/loras/${encodeURIComponent(file)}`, {
    data: { name, data: {} },
  });
  // The fake Radiance offers one adapter, so the facet stands in for a result made with this one.
  await page.route("**/api/gallery/filters*", async (route) => {
    const facets = await (await route.fetch()).json();
    await route.fulfill({ json: { ...facets, loras: [{ count: 1, value: file }] } });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Gallery Filters", exact: true }).click();
  const filter = page.getByRole("dialog", { name: "Filter", exact: true });
  await expect(filter.getByText(name)).toBeVisible();
  await expect(filter.getByText(file)).toHaveCount(0);
});
