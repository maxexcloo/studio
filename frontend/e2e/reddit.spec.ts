import type { Page } from "@playwright/test";

import { expect, test, unique } from "./fixtures";

// Reddit frames the Redlib stand-in (redlib.ts), whose bridge answers as the real one does.
const browser = (page: Page) => page.getByRole("dialog", { name: "Reddit", exact: true });
const redlib = (page: Page) => page.frameLocator('iframe[title="Redlib"]');
const showing = (page: Page, title: string) =>
  expect(redlib(page).getByRole("heading", { name: title, exact: true })).toBeVisible();
const button = (page: Page, name: string) =>
  browser(page).getByRole("button", { name, exact: true });

async function openReddit(page: Page) {
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Reddit…", exact: true }).click();
  await showing(page, "Front page");
}

test("Reddit opens Redlib from Import and a gallery post imports as a run", async ({ page }) => {
  await openReddit(page);
  await redlib(page).getByRole("link", { name: "A flock over the bay" }).click();
  await showing(page, "A flock over the bay");
  await button(page, "Import").click();
  await button(page, "Open Run").click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page.getByText("This Run", { exact: true })).toBeVisible();
});

test("Back and Forward follow the frame's own history, and Close leaves it", async ({ page }) => {
  await openReddit(page);
  await expect(button(page, "Back")).toBeDisabled();
  await redlib(page).getByRole("link", { name: "A heron at dawn" }).click();
  await showing(page, "A heron at dawn");
  await redlib(page).getByRole("link", { name: "u/heronwatcher" }).click();
  await showing(page, "u/heronwatcher");
  await button(page, "Back").click();
  await showing(page, "A heron at dawn");
  // The device's Back steps through the same history; Playwright's would wait for a page load.
  await page.evaluate(() => history.back());
  await showing(page, "Front page");
  await expect(button(page, "Back")).toBeDisabled();
  await button(page, "Forward").click();
  await showing(page, "A heron at dawn");
  await page.evaluate(() => history.forward());
  await showing(page, "u/heronwatcher");
  await expect(button(page, "Forward")).toBeDisabled();
  await button(page, "Close").click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
});

test("Search and a new feed open their pages in the frame @shared", async ({ page }) => {
  const name = unique("Wading Birds");
  await page.goto(`/images?${new URLSearchParams({ reddit: "/" })}`);
  await showing(page, "Front page");
  await browser(page).getByRole("textbox", { name: "Search Reddit" }).fill("heron");
  // Enter searches, so the field holds only its clear button.
  await expect(button(page, "Clear Search")).toBeVisible();
  await expect(button(page, "Search Reddit")).toHaveCount(0);
  await browser(page).getByRole("textbox", { name: "Search Reddit" }).press("Enter");
  await showing(page, "Search results");
  await button(page, "Lists").click();
  await page.getByRole("button", { name: "New Feed", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Feed", exact: true });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Subreddits" }).fill("r/birds, herons");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await showing(page, "r/birds");
  await expect(browser(page).getByText(name, { exact: true })).toBeVisible();
  await button(page, "Back").click();
  await showing(page, "Search results");
});

test("Import From URL opens a Reddit post in Reddit", async ({ page }) => {
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "From URL…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import From URL", exact: true });
  await dialog
    .getByRole("textbox", { name: "Link" })
    .fill("https://www.reddit.com/r/birds/comments/heron1/a_heron_at_dawn/");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await showing(page, "A heron at dawn");
  await expect(button(page, "Import")).toBeEnabled();
});

test("Recreate with AI imports a single-image post and opens the composer with a written prompt @shared", async ({
  page,
}) => {
  await page.goto(`/images?${new URLSearchParams({ reddit: "/r/birds/comments/heron1/" })}`);
  await showing(page, "A heron at dawn");
  await button(page, "Recreate with AI").click();
  // The fake Radiance reads the imported image and writes a fixed prompt for it.
  await expect(browser(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A small synthetic landscape with a bright foreground, soft daylight",
  );
});
