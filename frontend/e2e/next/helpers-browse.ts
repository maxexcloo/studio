// Locators for the Reddit and Civitai browser, a dialog named Browse over the gallery.
import type { Page } from "@playwright/test";

import { expect, open } from "../fixtures";

export const browser = (page: Page) => page.getByRole("dialog", { name: "Browse", exact: true });

/** Opens Browse on a source from the gallery's Import & Export menu. */
export async function openSource(page: Page, source: "Civitai" | "Reddit") {
  await open(page, "/images");
  await page.getByRole("button", { name: "Import & Export", exact: true }).click();
  await page.getByRole("menuitem", { name: `${source}…`, exact: true }).click();
  await expect(browser(page)).toBeVisible();
  return browser(page);
}

/** A post or model opens in a sheet named by its title; its dialog stands apart from Browse's. */
export const sheet = (page: Page, title: string) =>
  page.getByRole("dialog", { name: title, exact: true });
