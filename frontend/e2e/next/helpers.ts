// Locators for the Solid app at /next, whose names differ from the current app's.
import type { Locator, Page } from "@playwright/test";

import { expect, isPhone } from "../fixtures";

/** A gallery tile by its media ID; generated items are named by model and time, not prompt. */
export const tile = (page: Page, id: number) => page.locator(`[role="button"][data-id="${id}"]`);

/** The gallery search field; phones open it from a button. */
export async function searchGallery(page: Page, text: string) {
  if (isPhone(page)) await page.getByRole("button", { name: "Search", exact: true }).click();
  const field = page.getByRole("searchbox", { name: "Search Images", exact: true });
  await field.fill(text);
  return field;
}

/**
 * Gallery lists stop after one page of two, so fewer items load than match. The next page fails
 * rather than hanging, since navigation waits on a page still loading.
 */
export const onePage = (page: Page) =>
  page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor")) return route.fulfill({ status: 404, json: {} });
    if (!url.searchParams.has("ids")) url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });

/** The View menu's button, named by the current view. */
export const viewButton = (page: Page) =>
  page
    .getByRole("region", { name: "Images", exact: true })
    .locator("button[aria-haspopup]")
    .first();

/** Picks an entry from the open menu. */
export const pick = (page: Page, name: string) =>
  page.getByRole("menu").getByText(name, { exact: true }).click();

/** Picks a view; the View menu's checked rows keep it open, so Escape closes it. */
export async function chooseView(page: Page, view: string) {
  await viewButton(page).click();
  await pick(page, view);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
}

/** Opens the Filters panel. */
export async function openFilters(page: Page) {
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

/** Picks one option of a filter category: the category list shows one category's options at a time. */
export async function pickFilter(panel: Locator, category: string, option: string) {
  await panel.getByRole("tab", { name: category, exact: true }).click();
  await panel.getByText(option, { exact: true }).click();
}

/** Closes the Filters panel through its primary button. */
export const closeFilters = (panel: Locator) =>
  panel.getByRole("button", { name: /^(Done|Show \d+)$/ }).click();

export const selectionBar = (page: Page) =>
  page.getByRole("toolbar", { name: "Selection", exact: true });

/** The viewer's action buttons, which sit over the media rather than inside it. */
// The Details panel repeats some names (Edit); the bar comes first.
export const action = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).first();

/** The viewer's prompt field, apart from the composer's. */
export const promptField = (page: Page) => page.getByPlaceholder("Prompt…");

/** Waits for the viewer's actions, which show once the item has loaded. */
export const viewerReady = (page: Page) => expect(action(page, "More")).toBeVisible();

/** Opens a generation menu: its own button on desktop, a submenu of Create on phones. */
export async function openMenu(page: Page, name: string) {
  if (!isPhone(page)) return action(page, name).click();
  await action(page, "Create").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** Escape until the viewer is gone: on desktop the first one closes the Details panel. */
export const closeViewer = (page: Page) =>
  expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/(images|videos)$/, { timeout: 500 });
  }).toPass();
