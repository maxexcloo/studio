import type { Page } from "@playwright/test";

import { chatRuns, expect, generate, isPhone, open, test, unique, viewer } from "./fixtures";
import { closeViewer, searchFor, tab, tile, viewButton, viewerReady } from "./helpers";

/** Settings' layer, named on phones by the section its title picks. */
const settings = (page: Page) =>
  page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Close", exact: true }) });

test("Back and Forward step through pages, and a menu between them keeps Forward", async ({
  page,
}) => {
  test.skip(isPhone(page), "Desktop's history");
  await open(page, "/images");
  await tab(page, "Videos").click();
  await expect(page).toHaveURL(/\/videos$/);
  await tab(page, "Chat").click();
  await expect(page).toHaveURL(/\/chat/);
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await viewButton(page).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL(/\/videos$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/chat/);
});

test("Back with a menu open leaves the page and closes the menu", async ({ page }) => {
  test.skip(isPhone(page), "Desktop's history");
  await open(page, "/images");
  await tab(page, "Videos").click();
  await viewButton(page, "Videos").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByRole("menu")).toBeHidden();
});

test("Back closes the viewer in one step from any item, and Forward opens it again", async ({
  page,
  request,
}) => {
  test.skip(isPhone(page), "Desktop's history");
  const prompt = unique("A lantern on the stair");
  await generate(request, { prompt });
  const [last] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 2);
  await tile(page, last!).click();
  await viewerReady(page);
  await page.keyboard.press("ArrowRight");
  await expect(page).not.toHaveURL(new RegExp(`/images/${last}$`));
  const next = page.url();
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(viewer(page)).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL(next);
  await viewerReady(page);
});

test("Back closes Settings after a section switch, and Forward opens it again", async ({
  page,
}) => {
  test.skip(isPhone(page), "Desktop's history");
  await open(page, "/images");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(settings(page)).toBeVisible();
  await settings(page).getByRole("link", { name: "Appearance", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(settings(page)).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await expect(settings(page)).toBeVisible();
});

test("A phone's Back closes an open menu and stays on the page", async ({ page }) => {
  test.skip(!isPhone(page), "Phones keep an entry for each menu");
  await open(page, "/images");
  await tab(page, "Videos").click();
  await viewButton(page, "Videos").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(page).toHaveURL(/\/videos$/);
});

test("Forward onto a narrowing since removed steps straight back", async ({ page, request }) => {
  test.skip(isPhone(page), "Desktop's history");
  const [id] = (await generate(request, { prompt: unique("A narrowed shoal") })).results;
  await open(page, "/videos");
  await page.evaluate((to) => {
    const link = Object.assign(document.createElement("a"), { href: to });
    document.body.append(link);
    link.click();
  }, `/images?ids=${id}`);
  const chip = page.getByRole("button", { name: "Remove Chat Results", exact: true });
  await expect(chip).toBeVisible();
  await expect(tile(page, id!)).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL(/\/images$/);
  await expect(chip).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
});

test.describe("In iOS Safari", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });

  test("Studio takes no history entries, and its own Close and Back still work", async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(!isPhone(page) || browserName !== "webkit", "iOS Safari");
    const prompt = unique("A swipe-proof reef");
    const [id] = (await generate(request, { prompt })).results;
    await open(page, "/images");
    const length = await page.evaluate(() => history.length);
    await tab(page, "Videos").click();
    await expect(page).toHaveURL(/\/videos$/);
    await viewButton(page, "Videos").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await expect(settings(page)).toBeVisible();
    await settings(page).getByRole("button", { name: "Close", exact: true }).click();
    await expect(settings(page)).toBeHidden();
    await expect(page).toHaveURL(/\/videos$/);
    await tab(page, "Images").click();
    await searchFor(page, prompt, 1);
    await tile(page, id!).click();
    await viewerReady(page);
    await closeViewer(page);
    await expect(page).toHaveURL(/\/images$/);
    expect(await page.evaluate(() => history.length)).toBe(length);
  });

  test("A chat opened from the list goes back to the list", async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(!isPhone(page) || browserName !== "webkit", "iOS Safari");
    const title = unique("Back to the list");
    const id = await chatRuns(request, title, [unique("One")]);
    await open(page, "/images");
    await tab(page, "Chat").click();
    await page.getByRole("link", { name: new RegExp(`^${title} `) }).click();
    await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByRole("link", { name: new RegExp(`^${title} `) })).toBeVisible();
  });
});
