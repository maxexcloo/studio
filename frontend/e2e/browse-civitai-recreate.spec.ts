import type { Page } from "@playwright/test";

import { expect, isPhone, test, upload } from "./fixtures";
import {
  browser,
  civitaiPictures,
  civitaiViewer,
  modelDetails,
  openSource,
  sheet,
  showTab,
} from "./helpers-browse";

const picture = (page: Page) =>
  browser(page).getByRole("link", { name: "Image by painter", exact: true }).first();
const bar = (page: Page) => page.locator("[data-chrome]").getByRole("toolbar");

test("Recreate opens Clone for a picture whose LoRA isn't installed, without opening Details", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  const read = page.waitForResponse(/\/api\/plugins\/civitai\/resources\?/);
  await picture(page).click();
  await expect(civitaiViewer(page)).toBeAttached();
  await read;
  const recreate = bar(page).getByRole("button", { name: "Recreate", exact: true });
  // Its choices give way to the sheet once what the picture used is read.
  await expect(recreate).not.toHaveAttribute("aria-haspopup", /.*/);
  await recreate.click();
  // An account that can't install sees what is left out.
  const clone = sheet(page, "Clone");
  await expect(clone.getByRole("switch", { name: "Ink Wash" })).not.toBeChecked();
  await expect(clone.getByText("Not installed")).toBeVisible();
  await clone.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(clone).toBeHidden();
  await expect(civitaiViewer(page)).toBeAttached();
});

test("Recreate in Composer says which LoRAs it left out and offers Clone @shared", async ({
  page,
  request,
}) => {
  test.skip(isPhone(page), "A right-click opens the menu");
  await civitaiPictures(page);
  // Studio's server can't reach the pictures the page is given, so an upload stands for the import.
  const id = await upload(request, "civitai-recreate.png", [60, 120, 90]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  await page.route("**/api/plugins/civitai/media/*/import", (route) =>
    route.fulfill({ json: imported }),
  );
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await picture(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "More in Recreate", exact: true }).click();
  const clone = page.getByRole("menuitem", { name: /^Clone…/ });
  await expect(clone).toContainText("1 LoRA isn't installed");
  await page.getByRole("menuitem", { name: /^Recreate in Composer/ }).click();
  await expect(page.getByText("1 LoRA isn't installed", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clone…", exact: true }).click();
  await expect(sheet(page, "Clone")).toBeVisible();
});

test("A Civitai image whose post says nothing of its models says so @shared", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page)
    .locator("[data-tile='media:11']")
    .getByRole("link", { name: "Image by painter", exact: true })
    .click();
  const details = await modelDetails(page);
  await expect(details.getByText("Its post doesn't share its models or LoRAs.")).toBeVisible();
});
