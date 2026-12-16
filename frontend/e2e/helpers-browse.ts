// Locators for the Reddit and Civitai browser, a full-page dialog named Browse over all of Studio.
import type { Page } from "@playwright/test";

import { expect, open } from "./fixtures";

export const browser = (page: Page) => page.getByRole("dialog", { name: "Browse", exact: true });

/** Opens Browse on a source from the wordmark's Browse menu. */
export async function openSource(page: Page, source: "Civitai" | "Reddit") {
  await open(page, "/images");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitem", { name: source, exact: true }).click();
  await expect(browser(page)).toBeVisible();
  return browser(page);
}

/** A post or model opens in a sheet named by its title; its dialog stands apart from Browse's. */
export const sheet = (page: Page, title: string) =>
  page.getByRole("dialog", { name: title, exact: true });

/** Imports the selected tiles from the selection bar. */
export const importSelected = (page: Page) =>
  browser(page)
    .getByRole("toolbar", { name: "Selection" })
    .getByRole("button", { name: "Import", exact: true })
    .click();

/** Picks an item from Studio's mark, the browser's way to Studio's pages and its other source. */
export async function pickFromMark(page: Page, item: string) {
  await browser(page).getByRole("button", { name: "Studio", exact: true }).click();
  // The browsers are radio rows (the one shown is checked); Studio's pages are plain rows.
  await page.getByRole("menu").getByText(item, { exact: true }).click();
}
