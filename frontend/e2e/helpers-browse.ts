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
  await browser(page).locator("header").getByRole("button", { name: "View", exact: true }).click();
  const row = page.getByRole("menuitemradio", { name: layout, exact: true });
  if ((await row.getAttribute("aria-checked")) !== "true") {
    await row.click();
    await expect(page.getByRole("menu")).toHaveCount(0);
  } else {
    await closeMenus(page);
  }
}

/** Closes any menu left open; a phone's drilled-in submenu may take an Escape to step out first. */
async function closeMenus(page: Page) {
  for (let i = 0; i < 2 && (await page.getByRole("menu").count()); i++)
    await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

/** A sheet by its title, as a post or model without pictures opens in; its dialog stands apart from Browse's. */
export const sheet = (page: Page, title: string) =>
  page.getByRole("dialog", { name: title, exact: true });

/** The bar of what can be done with the tiles selected. */
export const selectionBar = (page: Page) =>
  browser(page).getByRole("toolbar", { name: "Selection", exact: true });

/** Imports the selected tiles from the selection bar, whose ⋯ holds it on a phone. */
export async function importSelected(page: Page) {
  const bar = selectionBar(page);
  if (!isPhone(page)) return bar.getByRole("button", { name: "Import", exact: true }).click();
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Import", exact: true }).click();
}

/** Switches between Studio, Civitai and Reddit from the mark. */
export async function pickFromMark(page: Page, item: "Studio" | "Civitai" | "Reddit") {
  await browser(page).getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitemradio", { name: item, exact: true }).click();
}

/**
 * Holds the browser to its layout: Studio's top bar over the gallery's toolbar, each one line, with
 * every control inside the screen.
 */
export async function expectCompact(page: Page) {
  const header = browser(page).locator("header").first();
  const box = (await header.boundingBox())!;
  // The top bar's 60 px and a toolbar line of 48 px (or 56 on desktop), plus a phone search row when open.
  const searchRow = isPhone(page) && (await header.locator("input").count()) > 0;
  expect(box.height).toBeLessThanOrEqual(isPhone(page) ? (searchRow ? 160 : 108) : 116);
  const width = page.viewportSize()!.width;
  const edges = await header
    .locator("button, a, input")
    .evaluateAll((all) =>
      all
        .filter((e) => e.getClientRects().length)
        .map((e) => [e.getBoundingClientRect().left, e.getBoundingClientRect().right]),
    );
  for (const [left, right] of edges) {
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(width);
  }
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

/** Civitai's and Reddit's pages, in the top bar as Studio's, once the browser shows. */
async function browsePages(page: Page) {
  const nav = browser(page).getByRole("navigation", { name: /^(Civitai|Reddit)$/ });
  await nav.waitFor();
  return nav;
}

/** Shows one of the kinds of item a browser lists. */
export const showTab = async (page: Page, name: string) =>
  (await browsePages(page)).getByRole("button", { name, exact: true }).click();

/** The kind of item shown. */
export const expectTab = async (page: Page, name: string) =>
  expect((await browsePages(page)).getByRole("button", { name, exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );

/** The Sort button, named by the sort chosen. */
export const sortButton = (page: Page) =>
  browser(page)
    .locator("header")
    .getByRole("button", { name: /^Sort: / });

/**
 * Picks a sort, a ranked one with its time from under its heading, in one press.
 */
export async function pickSort(page: Page, sort: string, time?: string) {
  await sortButton(page).click();
  const menu = page.getByRole("menu", { name: /^Sort: / });
  await (time ? menu.getByRole("group", { name: sort, exact: true }) : menu)
    .getByRole("menuitemradio", { name: time ?? sort, exact: true })
    .click();
}

/** The dropdown of where a browser is looking, named by the place shown. */
export const places = (page: Page) => browser(page).getByRole("button", { name: /^Places: / });

/** A browser's search field, opened on a phone's search row from its icon. */
export async function searchBox(page: Page, name: string) {
  // Reddit's is a combobox, as it lists suggestions.
  const box = browser(page)
    .getByRole("textbox", { name, exact: true })
    .or(browser(page).getByRole("combobox", { name, exact: true }));
  if (isPhone(page) && !(await box.isVisible())) {
    const toggle = browser(page)
      .getByRole("button", { name: /^Search / })
      .first();
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  }
  return box;
}

/** The place's own actions button directly right of Places (⋯ or a lone action icon button). */
export const placeMore = (page: Page) =>
  browser(page)
    .locator("header")
    .getByRole("button", { name: /^More for / });

/** One of the place's own actions, such as Follow, opened from the place's actions button beside Places. */
export async function placeAction(page: Page, name: string) {
  const lone = browser(page).locator("header").getByRole("button", { name, exact: true });
  if (await lone.count()) return lone;
  const menu = page.getByRole("menu", { name: /^More for / });
  await expect(menu).toBeHidden();
  await placeMore(page).click();
  return menu
    .getByRole("menuitem", { name, exact: true })
    .or(menu.getByRole("menuitemradio", { name, exact: true }));
}

/** Checks that the place's own actions sit beside Places, start with `lead` and end with `last`. */
export async function expectPlaceMenu(page: Page, lead: string[], last: string) {
  await expect(placeMore(page)).toBeVisible();
  await placeMore(page).click();
  const menu = page.getByRole("menu", { name: /^More for / });
  const rows = (
    await menu.getByRole("menuitem").or(menu.getByRole("menuitemradio")).allTextContents()
  ).map((t) => t.trim());
  expect(rows.slice(0, lead.length)).toEqual(lead);
  expect(rows.at(-1)).toBe(last);
  await page.keyboard.press("Escape");
}

/** Opens a place from the dropdown, such as Liked or a collection. */
export async function showPlace(page: Page, name: string) {
  await places(page).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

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
