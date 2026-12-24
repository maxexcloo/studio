// Locators for the Reddit and Civitai browser, a full-page dialog named Browse over all of Studio.
import type { Page } from "@playwright/test";

import { expect, isPhone, open } from "./fixtures";
import { civitaiMedia } from "./upstream";

export const browser = (page: Page) => page.getByRole("dialog", { name: "Browse", exact: true });

/**
 * Opens Browse on a source from the mark's switch, in `layout`: Feed unless named, as most specs
 * look at a feed's cards.
 */
export async function openSource(
  page: Page,
  source: "Civitai" | "Reddit",
  layout: "Default" | "Feed" | "Grid" = "Feed",
) {
  await open(page, "/images");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitemradio", { name: source, exact: true }).click();
  await expect(browser(page)).toBeVisible();
  await chooseLayout(page, layout);
  return browser(page);
}

/** Chooses a layout in Browse's View menu. */
export async function chooseLayout(page: Page, layout: "Default" | "Feed" | "Grid") {
  await browser(page).getByRole("button", { name: "View", exact: true }).click();
  const row = page.getByRole("menuitemradio", { name: layout, exact: true });
  if ((await row.getAttribute("aria-checked")) === "true") await page.keyboard.press("Escape");
  else await row.click();
  await expect(page.getByRole("menu")).toBeHidden();
}

/** A sheet by its title, as a post or model without pictures opens in; its dialog stands apart from Browse's. */
export const sheet = (page: Page, title: string) =>
  page.getByRole("dialog", { name: title, exact: true });

/** Imports the selected tiles from the selection bar. */
export const importSelected = (page: Page) =>
  browser(page)
    .getByRole("toolbar", { name: "Selection" })
    .getByRole("button", { name: "Import", exact: true })
    .click();

/** Switches between Studio, Civitai and Reddit from the mark. */
export async function pickFromMark(page: Page, item: "Studio" | "Civitai" | "Reddit") {
  await browser(page).getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitemradio", { name: item, exact: true }).click();
}

/**
 * Holds the browser to its layout: a header of two lines at most, nothing scrolling sideways in it,
 * and a phone's bar of controls at the foot, which the end of the content scrolls clear of.
 */
export async function expectCompact(page: Page) {
  const header = browser(page).locator("header").first();
  const lines = await header
    .locator("[data-line]")
    .evaluateAll((all) => all.map((line) => line.getBoundingClientRect().height));
  expect(lines.length).toBe(2);
  // A line holds one row of 44 px controls.
  expect(Math.max(...lines)).toBeLessThan(64);
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(132);
  const bar = browser(page).locator("[data-browse-bar]");
  if (!isPhone(page)) return expect(bar).toHaveCount(0);
  const box = (await bar.getByRole("toolbar").boundingBox())!;
  expect(box.height).toBeLessThan(64);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  // Scrolled to the end, the last tile or post stands clear above it.
  await expect(async () => {
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const last = await browser(page)
      .locator("[data-post], [data-tile]")
      .evaluateAll((all) => Math.max(...all.map((e) => e.getBoundingClientRect().bottom)));
    expect(last).toBeLessThanOrEqual(box.y);
  }).toPass();
  await page.evaluate(() => scrollTo(0, 0));
}

/** Civitai's media host, which the stand-in API names, answers in the browser. */
export async function civitaiPictures(page: Page) {
  await page.context().route(`${civitaiMedia}/**`, (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAAAAACw=", "base64"),
    }),
  );
}

/** Shows one of Civitai's views: a tab on desktop, a row of the picker on a phone. */
export async function showTab(page: Page, name: string) {
  if (!isPhone(page)) return browser(page).getByText(name, { exact: true }).click();
  await browser(page).getByRole("button", { name: "Show", exact: true }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

/** The view shown: the tab chosen on desktop, the picker's name on a phone. */
export const expectTab = (page: Page, name: string) =>
  isPhone(page)
    ? expect(browser(page).getByRole("button", { name: "Show", exact: true })).toHaveText(name)
    : expect(browser(page).getByRole("radio", { name, exact: true })).toBeChecked();

export const civitaiViewer = (page: Page) =>
  page.getByRole("dialog", { name: "Viewer", exact: true });

/** A model's Details: beside its pictures on desktop, a sheet on a phone. */
export async function modelDetails(page: Page) {
  await expect(civitaiViewer(page)).toBeAttached();
  if (!isPhone(page)) return page.getByRole("complementary", { name: "Details", exact: true });
  await page.getByRole("button", { name: "Details", exact: true }).click();
  return sheet(page, "Details");
}

export async function openModel(page: Page) {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByRole("link", { name: "Ink Wash", exact: true }).click();
  return modelDetails(page);
}
