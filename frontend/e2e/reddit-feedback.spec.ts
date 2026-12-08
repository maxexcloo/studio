import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

// Reddit's work and failures always show: importing says so, and a failed import or a page
// whose bridge never answers says why (the Redlib stand-in is redlib.ts).
const open = (page: Page, path: string) =>
  page.goto(`/images?${new URLSearchParams({ reddit: path })}`);
const viewPost = async (page: Page, title: string) => {
  await page
    .getByRole("list", { name: "Posts", exact: true })
    .getByRole("button", { name: title })
    .click();
  return page.getByRole("dialog", { name: title, exact: true });
};

test("Importing a post shows its progress, then that it is done", async ({ page }) => {
  await open(page, "/r/birds");
  const viewer = await viewPost(page, "A slow egret");
  await viewer.getByRole("button", { name: "Import", exact: true }).click();
  await expect(viewer.getByRole("status")).toHaveText("Importing…");
  await expect(viewer.getByRole("button", { name: "Imported", exact: true })).toBeDisabled();
});

test("A failed import says why", async ({ page }) => {
  await open(page, "/r/birds");
  const viewer = await viewPost(page, "A heron long gone");
  await viewer.getByRole("button", { name: "Import", exact: true }).click();
  // The missing picture says so too, in its own alert.
  await expect(
    viewer.getByRole("alert").filter({ hasText: "Nothing was imported." }),
  ).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Import", exact: true })).toBeEnabled();
});

test("A Redlib page whose bridge never answers says Studio can't import from it", async ({
  page,
}) => {
  await open(page, "/quiet");
  await expect(
    page.getByRole("dialog", { name: "Comments", exact: true }).getByRole("alert"),
  ).toContainText("Redlib didn't answer", { timeout: 15_000 });
});
