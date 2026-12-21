import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique, viewer } from "./fixtures";
import { searchFor, tab, tile, viewButton, viewerReady } from "./helpers";

const settings = (page: Page) => page.getByRole("dialog", { name: "Settings", exact: true });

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
