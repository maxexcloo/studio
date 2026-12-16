import type { Page } from "@playwright/test";

import { expect, open, test, unique, upload } from "./fixtures";
import { openFilters, pickFilter } from "./helpers";
import { browser, importSelected, openSource, sheet } from "./helpers-browse";
import { civitaiMedia } from "./upstream";

/** Civitai's media host, which the stand-in API names, answers in the browser. */
async function civitaiPictures(page: Page) {
  await page.context().route(`${civitaiMedia}/**`, (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAAAAACw=", "base64"),
    }),
  );
}

async function openModel(page: Page) {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page)
    .getByRole("button", { name: /Ink Wash/ })
    .click();
  const model = sheet(page, "Ink Wash");
  await expect(model).toBeVisible();
  return model;
}

test("Civitai lists models and opens one with its version, trigger words and licence", async ({
  page,
}) => {
  const model = await openModel(page);
  await expect(model.getByText("Flux.1 D", { exact: true })).toBeVisible();
  await expect(model.getByRole("button", { name: /^inkwash/ })).toBeVisible();
  await expect(model.getByText(/Commercial use/)).toBeVisible();
});

// Parity gap: the Type select does not open on a click in CI (#2508 fixes next's selects).
test.fixme("Civitai's Type filter narrows the listing @shared", async ({ page }) => {
  await civitaiPictures(page);
  const asked: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/plugins/civitai/models") asked.push(url);
  });
  await openSource(page, "Civitai");
  const option = page.getByRole("option", { name: "LoRAs", exact: true });
  await expect(async () => {
    await browser(page)
      .getByRole("button", { name: /^Type / })
      .click();
    await expect(option).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await option.click();
  await expect.poll(() => asked.at(-1)?.searchParams.getAll("kind")).toEqual(["lora"]);
});

// Parity gap: Add to Library answers "Model downloads are unavailable" and never shows In Library.
test.fixme("Civitai adds a model version to Library for administrators @shared", async ({
  page,
}) => {
  const model = await openModel(page);
  await model.getByRole("button", { name: "Add to Library", exact: true }).click();
  await expect(model.getByRole("button", { name: "In Library", exact: true })).toBeDisabled();
});

// Parity gap: the Saved tab does not respond to a click in CI.
test.fixme("Civitai bookmarks a model and lists it under Saved @shared", async ({ page }) => {
  const model = await openModel(page);
  // Specs share the account's bookmarks, and none removes one.
  const add = model.getByRole("button", { name: "Bookmark", exact: true });
  if (await add.isVisible()) await add.click();
  await expect(model.getByRole("button", { name: "Remove Bookmark", exact: true })).toBeVisible();
  await model.getByRole("button", { name: "Close", exact: true }).click();
  await browser(page).getByRole("radio", { name: "Saved", exact: true }).click({ force: true });
  await expect(browser(page).getByRole("button", { name: /Ink Wash/ })).toBeVisible();
});

test("A Civitai image becomes a composer reference once imported", async ({ page, request }) => {
  await civitaiPictures(page);
  // Studio's server can't reach the stand-in's picture host, so the import answers with an upload.
  const id = await upload(request, "civitai-heron.png", [40, 90, 160]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  let imports = 0;
  await page.route("**/api/plugins/civitai/media/*/import", (route) => {
    imports++;
    return route.fulfill({ json: imported });
  });
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  // Parity gap: image tiles have no accessible name, so the first is found by its picture.
  await browser(page).locator("button:has(img)").first().click();
  await page.getByRole("toolbar").getByRole("button", { name: "Reference", exact: true }).click();
  await expect(page).toHaveURL(/\/create$/);
  expect(imports).toBe(1);
});

// Parity gap: search filters on the server only, so loaded results are not searchable.
test.fixme("Civitai searches loaded models", async ({ page }) => {
  await openSource(page, "Civitai");
  await browser(page).getByRole("textbox", { name: "Search Loaded Results" }).fill("unrelated");
});

// Parity gap: the address keeps no Civitai place, so a link or reload opens the model listing.
test.fixme("Civitai's page survives a reload and opens from a link @shared", async ({ page }) => {
  await open(page, `/images?${new URLSearchParams({ civitai: "/models/7" })}`);
  await expect(sheet(page, "Ink Wash")).toBeVisible();
});

test("Civitai's filters ask Civitai for a rating, creator and tag @shared", async ({ page }) => {
  await openSource(page, "Civitai");
  const panel = await openFilters(page);
  const asked = page.waitForRequest((r) => {
    const url = new URL(r.url());
    return (
      url.pathname === "/api/plugins/civitai/models" &&
      url.searchParams.get("rating") === "2" &&
      url.searchParams.get("username") === "painter" &&
      url.searchParams.get("tag") === "ink"
    );
  });
  await pickFilter(panel, "Rating", "PG-13");
  await panel.getByRole("textbox", { name: "Creator", exact: true }).fill("painter");
  await panel.getByRole("textbox", { name: "Creator", exact: true }).press("Enter");
  await panel.getByRole("textbox", { name: "Tag", exact: true }).fill("ink");
  await panel.getByRole("textbox", { name: "Tag", exact: true }).press("Enter");
  await asked;
});

test("Civitai lists videos in their own tab", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Videos", { exact: true }).click();
  await expect(browser(page).getByRole("button", { name: "Video by painter" })).toBeVisible();
});

test("Selected Civitai images import together", async ({ page, request }) => {
  await civitaiPictures(page);
  const id = await upload(request, "civitai-selected.png", [90, 40, 160]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  let imports = 0;
  await page.route("**/api/plugins/civitai/media/*/import", (route) => {
    imports++;
    return route.fulfill({ json: imported });
  });
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await browser(page).getByRole("button", { name: "Image by painter" }).first().click();
  await browser(page).getByRole("button", { name: "Image by painter" }).nth(1).click();
  await importSelected(page);
  await expect(page.getByText("Imported 2 to Images")).toBeVisible();
  expect(imports).toBe(2);
});

test("A saved Civitai search lists under Saved", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const name = unique("Moss");
  await browser(page).getByRole("button", { name: "Save Search", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await browser(page).getByRole("radio", { name: "Saved", exact: true }).click({ force: true });
  await expect(browser(page).getByRole("button", { name, exact: true })).toBeVisible();
});
