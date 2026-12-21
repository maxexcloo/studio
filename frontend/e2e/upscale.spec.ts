import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { viewerReady } from "./helpers";

const upscaleMenu = (page: Page) => page.locator('[data-menu="upscale"]');

/** Opens the Upscale menu's `row` submenu and picks the upscale named by `name`. */
async function pickUpscale(page: Page, row: string, name: RegExp) {
  await upscaleMenu(page).click();
  const entry = page.getByRole("menuitem", { name });
  await expect(async () => {
    if (!(await entry.isVisible()))
      await page.getByRole("menuitem", { name: row, exact: true }).click();
    await expect(entry).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(page.getByRole("menuitem", { name: /^Fixture (ImageSR|SeedVR2) · / })).toHaveCount(
    2,
  );
  // A mouse moving into the submenu reads to Kobalte as leaving the menu, so phones tap.
  await (isPhone(page) ? entry.tap() : entry.click());
}

test("Each of an item's upscales opens from the Upscale menu and the compare view", async ({
  page,
  request,
}) => {
  const [image] = (await generate(request, { prompt: unique("A twice upscaled pier") })).results;
  const upscale = (model: string) =>
    generate(request, { scale: 2 }, "done", { kind: "upscale", model, parentId: image! });
  await upscale("fixture-imagesr");
  await upscale("fixture-seedvr2");
  const listed = await (await request.get(`/api/media/${image}/upscales`)).json();
  const [seedvr, imagesr] = listed as { id: number; model: string }[];
  expect([seedvr!.model, imagesr!.model]).toEqual(["fixture-seedvr2", "fixture-imagesr"]);

  await open(page, `/images/${image}`);
  await viewerReady(page);
  await pickUpscale(page, "View Upscale", /^Fixture ImageSR · \d+×\d+$/);
  await expect(page).toHaveURL(new RegExp(`/images/${imagesr!.id}$`));

  await open(page, `/images/${image}`);
  await viewerReady(page);
  await pickUpscale(page, "Compare", /^Fixture ImageSR · \d+×\d+$/);
  const compare = page.getByRole("dialog", { name: "Compare Upscale", exact: true });
  await expect(compare.getByText(/^Fixture ImageSR · /)).toBeVisible();
  await compare.getByRole("button", { name: "Choose Upscale", exact: true }).click();
  const other = page.getByRole("menuitemradio", { name: /^Fixture SeedVR2 · / });
  await (isPhone(page) ? other.tap() : other.click());
  await expect(compare.getByText(/^Fixture SeedVR2 · /)).toBeVisible();
  await compare.getByRole("button", { name: "View Upscale", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/images/${seedvr!.id}$`));
});

test("A clip's Upscale menu offers only the sizes and upscalers that fit it", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("A clip to upscale") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  await upscaleMenu(page).click();
  const menu = page.getByRole("menu");
  // The 32×18 clip grows to at most 64 px a side on Fixture SeedVR2, so only 2× fits.
  await expect(
    menu.getByRole("menuitemradio", { name: "Largest · 64×36", exact: true }),
  ).toBeVisible();
  await expect(menu.getByRole("menuitemradio", { name: "2× · 64×36", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitemradio", { name: /^4×/ })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Fixture SeedVR2", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Fixture ImageSR", exact: true })).toHaveCount(0);
});
