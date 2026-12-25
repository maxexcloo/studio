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
  await openFromHeader(page, "View");
  const row = page.getByRole("menuitemradio", { name: layout, exact: true });
  if ((await row.getAttribute("aria-checked")) !== "true") await row.click();
  await closeMenus(page);
}

/** Opens View, or Show: its own button on desktop, atop View on a phone. */
async function openFromHeader(page: Page, name: "View" | "Show") {
  const view = browser(page).locator("header").getByRole("button", { name: "View", exact: true });
  if (name === "View") return view.click();
  if (!isPhone(page)) return showMenu(page).click();
  await view.click();
  await page.getByRole("menuitem", { name: "Show", exact: true }).click();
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
 * Holds the browser to its layout: Studio's top bar over the gallery's toolbar, each one line, with
 * every control inside the screen.
 */
export async function expectCompact(page: Page) {
  const header = browser(page).locator("header").first();
  const box = (await header.boundingBox())!;
  // The top bar's 60 px and a toolbar line of 48 px, or 56 on desktop.
  expect(box.height).toBeLessThanOrEqual(isPhone(page) ? 108 : 116);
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

/** Reddit's Show menu after Back, named by the kind listed; a phone keeps it atop View. */
export const showMenu = (page: Page) =>
  browser(page)
    .locator("header")
    .getByRole("button", { name: /^(Media|Posts|Images|Videos)$/ });

/** Civitai's pages, in the top bar as Studio's, once the browser shows; Reddit has none. */
async function civitaiPages(page: Page) {
  await browser(page).getByRole("button", { name: "Refresh", exact: true }).waitFor();
  const pages = browser(page).getByRole("navigation", { name: "Civitai", exact: true });
  return (await pages.count()) ? pages : undefined;
}

/** Shows one of the kinds of item a browser lists: Civitai's page, or from Reddit's Show. */
export async function showTab(page: Page, name: string) {
  const pages = await civitaiPages(page);
  if (pages) return pages.getByRole("button", { name, exact: true }).click();
  await openFromHeader(page, "Show");
  await page.getByRole("menuitemradio", { name, exact: true }).click();
  await closeMenus(page);
}

/** The kind of item shown. */
export async function expectTab(page: Page, name: string) {
  const pages = await civitaiPages(page);
  if (pages)
    return expect(pages.getByRole("button", { name, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  if (!isPhone(page)) return expect(showMenu(page)).toHaveText(name);
  await openFromHeader(page, "Show");
  await expect(page.getByRole("menuitemradio", { name, exact: true })).toBeChecked();
  await closeMenus(page);
}

/** The Sort button, named by the sort chosen. */
export const sortButton = (page: Page) =>
  browser(page)
    .locator("header")
    .getByRole("button", { name: /^Sort: / });

/**
 * Picks a sort, with its time where it ranks one: a row of its own on desktop (`Top – This Week`); a
 * phone opens the sort's times from its row.
 */
export async function pickSort(page: Page, sort: string, time?: string) {
  await sortButton(page).click();
  if (!time) return page.getByRole("menuitemradio", { name: sort, exact: true }).click();
  if (!isPhone(page))
    return page.getByRole("menuitemradio", { name: `${sort} – ${time}`, exact: true }).click();
  await page.getByRole("menuitem", { name: sort, exact: true }).click();
  await page.getByRole("menuitemradio", { name: time, exact: true }).click();
}

/** The dropdown of where a browser is looking, named by the place shown. */
export const places = (page: Page) => browser(page).getByRole("button", { name: /^Places: / });

/** A browser's search field, opened over a phone's toolbar from its icon. */
export async function searchBox(page: Page, name: string) {
  const box = browser(page).getByRole("textbox", { name, exact: true });
  if (isPhone(page) && !(await box.isVisible()))
    await browser(page)
      .getByRole("button", { name: /^Search / })
      .first()
      .click();
  return box;
}

/** One of the place's own actions, such as Follow: its icon when alone, else a row of More beside the place. */
export async function placeAction(page: Page, name: string) {
  const header = browser(page).locator("header");
  const more = header.getByRole("button", { name: "More", exact: true });
  await expect(
    header.getByRole("button", { name: /^(More|Follow|Unfollow)$/ }).first(),
  ).toBeVisible();
  if (!(await more.count())) return header.getByRole("button", { name, exact: true });
  await more.click();
  return page.getByRole("menuitem", { name, exact: true });
}

/** Opens a place from the dropdown, such as Saved or a collection. */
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
