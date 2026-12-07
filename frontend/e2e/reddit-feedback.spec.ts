import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

// Reddit's work and failures always show: importing says so, and a failed import or a page
// whose bridge never answers says why (the Redlib stand-in is redlib.ts).
const browser = (page: Page) => page.getByRole("dialog", { name: "Reddit", exact: true });
const open = (page: Page, path: string) =>
  page.goto(`/images?${new URLSearchParams({ reddit: path })}`);
const button = (page: Page, name: string) =>
  browser(page).getByRole("button", { name, exact: true });

test("Importing a post shows its progress, then that it is done @shared", async ({ page }) => {
  await open(page, "/r/birds/comments/slow4/");
  await button(page, "Import").click();
  await expect(browser(page).getByRole("status")).toHaveText("Importing…");
  await expect(button(page, "Imported")).toBeDisabled();
});

test("A failed import says why", async ({ page }) => {
  await open(page, "/r/birds/comments/gone3/");
  await button(page, "Import").click();
  await expect(browser(page).getByRole("alert")).toContainText("Nothing was imported.");
  await expect(button(page, "Import")).toBeEnabled();
});

test("A page whose bridge never answers says Studio can't import from it", async ({ page }) => {
  await open(page, "/quiet");
  await expect(browser(page).getByRole("alert")).toContainText("Redlib didn't answer", {
    timeout: 15_000,
  });
});
