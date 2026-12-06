import type { Page } from "@playwright/test";

import { chooseView, expect, test, tile, unique } from "./fixtures";

const browser = (page: Page) => page.getByRole("dialog", { name: "Reddit", exact: true });

test("Reddit opens from Import and a gallery post imports as a run", async ({ page }) => {
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Reddit…", exact: true }).click();
  await expect(page).toHaveURL(/reddit=%2F/);
  await browser(page).getByRole("button", { name: "A flock over the bay" }).click();
  await expect(browser(page).getByRole("heading", { name: "A flock over the bay" })).toBeVisible();
  await expect(browser(page).getByText("2 Images", { exact: true })).toBeVisible();
  await browser(page).getByRole("button", { name: "Import", exact: true }).click();
  await browser(page).getByRole("button", { name: "Open Run", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page.getByText("This Run", { exact: true })).toBeVisible();
});

test("Reddit's pages are history entries that Back, Forward and Close move through", async ({
  page,
}) => {
  const heron = browser(page).getByRole("button", { name: "A heron at dawn" });
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Reddit…", exact: true }).click();
  await heron.click();
  await browser(page).getByRole("button", { name: "u/heronwatcher", exact: true }).click();
  await expect(page).toHaveURL(/reddit=%2Fu%2Fheronwatcher/);
  await page.goBack();
  await expect(page).toHaveURL(/reddit=%2Fcomments%2Fheron1/);
  await browser(page).getByRole("button", { name: "Back", exact: true }).click();
  await expect(heron).toBeVisible();
  await expect(browser(page).getByRole("button", { name: "Back", exact: true })).toBeDisabled();
  await browser(page).getByRole("button", { name: "Forward", exact: true }).click();
  await expect(page).toHaveURL(/reddit=%2Fcomments%2Fheron1/);
  await page.goForward();
  await expect(page).toHaveURL(/reddit=%2Fu%2Fheronwatcher/);
  await expect(browser(page).getByRole("button", { name: "Forward", exact: true })).toBeDisabled();
  await browser(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
  await page.goForward();
  await expect(page).toHaveURL(/reddit=%2F/);
});

test("Reddit's subreddits and users open from a post, and search lists matches @shared", async ({
  page,
}) => {
  await page.goto(`/images?${new URLSearchParams({ reddit: "/comments/heron1" })}`);
  await browser(page).getByRole("button", { name: "u/heronwatcher", exact: true }).click();
  await expect(page).toHaveURL(/reddit=%2Fu%2Fheronwatcher/);
  await expect(browser(page).getByRole("button", { name: "A heron at dawn" })).toBeVisible();
  await browser(page).getByRole("textbox", { name: "Search Reddit" }).fill("heron");
  await browser(page).getByRole("textbox", { name: "Search Reddit" }).press("Enter");
  await expect(page).toHaveURL(/reddit=%2Fsearch%3Fq%3Dheron/);
  await expect(browser(page).getByRole("button", { name: "A heron at dawn" })).toBeVisible();
  await expect(browser(page).getByRole("button", { name: "A flock over the bay" })).toHaveCount(0);
  await browser(page).getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/reddit=%2Fu%2Fheronwatcher/);
});

test("A new feed flags unreadable subreddits and opens once created @shared", async ({ page }) => {
  const name = unique("Wading Birds");
  await page.goto(`/images?${new URLSearchParams({ reddit: "/" })}`);
  await browser(page).getByRole("button", { name: "Lists", exact: true }).click();
  await page.getByRole("button", { name: "New Feed", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Feed", exact: true });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog
    .getByRole("textbox", { name: "Subreddits" })
    .fill("r/birds, closedbirds https://www.reddit.com/r/herons/");
  await dialog.getByRole("button", { name: "Check Availability", exact: true }).click();
  await expect(dialog.getByRole("row", { name: /r\/closedbirds/ })).toContainText("Private");
  await expect(dialog.getByRole("row", { name: /r\/birds/ })).not.toContainText("Private");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/reddit=%2Ff%2F/);
  await expect(browser(page).getByText(name, { exact: true })).toBeVisible();
  await expect(browser(page).getByRole("button", { name: "A heron at dawn" })).toBeVisible();
});

test("Import From URL saves a Reddit post's media", async ({ page }) => {
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "From URL…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import From URL", exact: true });
  await dialog
    .getByRole("textbox", { name: "Link" })
    .fill("https://www.reddit.com/r/birds/comments/heron1/a_heron_at_dawn/");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // Imports join the gallery, not Uploads, which holds files uploaded from this device.
  await chooseView(page, "Gallery");
  await expect(tile(page, "A heron at dawn").first()).toBeVisible();
});

test("Recreate with AI imports a single-image post and opens the composer with a written prompt @shared", async ({
  page,
}) => {
  await page.goto(`/images?${new URLSearchParams({ reddit: "/" })}`);
  await browser(page).getByRole("button", { name: "A heron at dawn" }).click();
  await browser(page).getByRole("button", { name: "Recreate with AI", exact: true }).click();
  // The fake Radiance reads the imported image and writes a fixed prompt for it.
  await expect(browser(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A small synthetic landscape with a bright foreground, soft daylight",
  );
});
