import type { Page } from "@playwright/test";

import { expect, test, unique, upload } from "./fixtures";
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

test("Civitai's Type filter narrows the listing @shared", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const panel = await openFilters(page);
  const asked = page.waitForRequest((r) => {
    const url = new URL(r.url());
    return (
      url.pathname === "/api/plugins/civitai/models" && url.searchParams.get("kind") === "lora"
    );
  });
  await pickFilter(panel, "Type", "LoRAs");
  await asked;
});

test("Civitai bookmarks a model and lists it under Saved @shared", async ({ page }) => {
  const model = await openModel(page);
  // Specs share the account's bookmarks, and none removes one.
  const add = model.getByRole("button", { name: "Bookmark", exact: true });
  if (await add.isVisible()) await add.click();
  await expect(model.getByRole("button", { name: "Remove Bookmark", exact: true })).toBeVisible();
  await model.getByRole("button", { name: "Close", exact: true }).click();
  await browser(page).getByText("Saved", { exact: true }).click();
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
  const dialog = page.getByRole("dialog", { name: "Save Search", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await browser(page).getByRole("radio", { name: "Saved", exact: true }).click({ force: true });
  await expect(browser(page).getByRole("button", { name, exact: true })).toBeVisible();
});

test("Browse has its own address: a reload keeps it and Back closes it in one step", async ({
  page,
}) => {
  await openSource(page, "Civitai");
  await expect(page).toHaveURL(/\/images\?civitai$/);
  await page.reload();
  await expect(browser(page)).toBeVisible();
  await expect(page).toHaveURL(/\/images\?civitai$/);
  await page.goBack();
  await expect(browser(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
});
