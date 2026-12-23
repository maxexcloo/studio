// Locators for the Reddit and Civitai browser, a full-page dialog named Browse over all of Studio.
import type { Page } from "@playwright/test";

import { expect, isPhone, open } from "./fixtures";

export const browser = (page: Page) => page.getByRole("dialog", { name: "Browse", exact: true });

/** Opens Browse on a source from the mark's switch. */
export async function openSource(page: Page, source: "Civitai" | "Reddit") {
  await open(page, "/images");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitemradio", { name: source, exact: true }).click();
  await expect(browser(page)).toBeVisible();
  return browser(page);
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
