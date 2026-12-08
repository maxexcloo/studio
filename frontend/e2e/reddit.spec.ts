import type { Page } from "@playwright/test";

import { expect, test, withActiveFilters } from "./fixtures";

// Reddit lists the Redlib stand-in's RSS (redlib.ts) natively, comments included.
const browser = (page: Page) => page.getByRole("dialog", { name: "Reddit", exact: true });
const posts = (page: Page) => browser(page).getByRole("list", { name: "Posts", exact: true });
const button = (page: Page, name: string) =>
  browser(page).getByRole("button", { name, exact: true });
const post = (page: Page, title: string) =>
  page.getByRole("dialog", { name: new RegExp(`^${title}( ·|$)`) });

async function openReddit(page: Page) {
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Reddit…", exact: true }).click();
  await expect(posts(page).getByRole("button", { name: "A heron at dawn" })).toBeVisible();
}

test("Reddit lists posts natively and a gallery post imports as a run", async ({ page }) => {
  await openReddit(page);
  await posts(page).getByRole("button", { name: "A flock over the bay" }).click();
  const viewer = post(page, "A flock over the bay");
  await expect(viewer).toHaveAccessibleName("A flock over the bay · 1 of 2");
  await viewer.getByRole("button", { name: "Import", exact: true }).click();
  await viewer.getByRole("button", { name: "Open Run", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await withActiveFilters(page, (chips) =>
    expect(chips.getByText(/^A flock over the bay/)).toBeVisible(),
  );
});

test("Back and Forward step between places, and Close leaves", async ({ page }) => {
  await openReddit(page);
  await expect(button(page, "Back")).toBeDisabled();
  await posts(page).getByRole("button", { name: "A heron at dawn" }).click();
  await post(page, "A heron at dawn").getByRole("button", { name: "r/birds" }).click();
  await expect(button(page, "r/birds")).toBeVisible();
  await expect(page).toHaveURL(/reddit=%2Fr%2Fbirds/);
  await button(page, "Back").click();
  await expect(button(page, "Front Page")).toBeVisible();
  await button(page, "Forward").click();
  await expect(button(page, "r/birds")).toBeVisible();
  await expect(button(page, "Forward")).toBeDisabled();
  await button(page, "Close").click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
});

test("Search lists its results, which Back leaves @shared", async ({ page }) => {
  await page.goto(`/images?${new URLSearchParams({ reddit: "/" })}`);
  await expect(button(page, "Front Page")).toBeVisible();
  await browser(page).getByRole("textbox", { name: "Search Reddit" }).fill("heron");
  // Enter searches, so the field holds only its clear button.
  await expect(button(page, "Clear Search")).toBeVisible();
  await expect(button(page, "Search Reddit")).toHaveCount(0);
  await browser(page).getByRole("textbox", { name: "Search Reddit" }).press("Enter");
  await expect(button(page, "Search")).toBeVisible();
  await expect(posts(page).getByRole("button", { name: "A heron at dawn" })).toBeVisible();
  await button(page, "Back").click();
  await expect(button(page, "Front Page")).toBeVisible();
});

test("A post's comments show in the viewer, from its feed @shared", async ({ page }) => {
  await openReddit(page);
  await posts(page).getByRole("button", { name: "A heron at dawn" }).click();
  const viewer = post(page, "A heron at dawn");
  await viewer.getByRole("button", { name: "Comments", exact: true }).click();
  const comments = viewer.getByRole("list", { name: "Comments", exact: true });
  await expect(comments.getByText("What a patient bird.")).toBeVisible();
  await expect(comments.getByText(/^u\/robin · /)).toBeVisible();
});

test("Import From URL opens a Reddit post natively, and it imports", async ({ page }) => {
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "From URL…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import From URL", exact: true });
  await dialog
    .getByRole("textbox", { name: "Link" })
    .fill("https://www.reddit.com/r/birds/comments/heron1/a_heron_at_dawn/");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const viewer = post(page, "A heron at dawn");
  await viewer.getByRole("button", { name: "Import", exact: true }).click();
  await expect(viewer.getByRole("button", { name: "Imported", exact: true })).toBeDisabled();
});

test("Recreate with AI imports the image shown and opens the composer with a written prompt @shared", async ({
  page,
}) => {
  await page.goto(`/images?${new URLSearchParams({ reddit: "/r/birds" })}`);
  await posts(page).getByRole("button", { name: "A heron at dawn" }).click();
  await post(page, "A heron at dawn")
    .getByRole("button", { name: "Recreate with AI", exact: true })
    .click();
  // The fake Radiance reads the imported image and writes a fixed prompt for it.
  await expect(browser(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A small synthetic landscape with a bright foreground, soft daylight",
  );
});

test("A post opens on Studio's Redlib or Reddit in a new tab @shared", async ({ page }) => {
  await page.goto(`/images?${new URLSearchParams({ reddit: "/r/birds" })}`);
  await posts(page).getByRole("button", { name: "A heron at dawn" }).click();
  const viewer = post(page, "A heron at dawn");
  await expect(viewer.getByRole("link", { name: "Open in Redlib" })).toHaveAttribute(
    "href",
    /^http:\/\/127\.0\.0\.1:\d+\/r\/birds\/comments\/heron1\/$/,
  );
  await expect(viewer.getByRole("link", { name: "Open on Reddit" })).toHaveAttribute(
    "href",
    "https://www.reddit.com/r/birds/comments/heron1/",
  );
});

test("A post whose image carries its generation settings says so @shared", async ({ page }) => {
  await page.goto(`/images?${new URLSearchParams({ reddit: "/r/birds" })}`);
  await posts(page).getByRole("button", { name: "A flock over the bay" }).click();
  const viewer = post(page, "A flock over the bay");
  await expect(viewer.getByLabel("Generation metadata from Automatic1111")).toBeVisible();
  await expect(viewer.getByText("a flock over the bay, dusk", { exact: true })).toBeVisible();
  await expect(viewer.getByText("dreamshaper_8", { exact: true })).toBeVisible();
});
