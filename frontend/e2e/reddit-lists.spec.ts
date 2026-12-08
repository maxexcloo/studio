import type { Page } from "@playwright/test";

import { expect, test, unique } from "./fixtures";

// Reddit's lists: the place menu beside its title and Add to List beside it, over the Redlib
// stand-in (redlib.ts).
const browser = (page: Page) => page.getByRole("dialog", { name: "Reddit", exact: true });
const showing = (page: Page, place: string) =>
  expect(browser(page).getByRole("button", { name: place, exact: true })).toBeVisible();
const button = (page: Page, name: string) =>
  browser(page).getByRole("button", { name, exact: true });
// The account's bookmarks and feeds are shared, so each test lists its own subreddit.
const subreddit = () => unique("birds").replace(" ", "");
const choice = (page: Page, name: string) =>
  page.getByRole("menu").last().locator('[role^="menuitem"]', { hasText: name }).first();

test("Add to List starts a feed with the subreddit shown, and the place menu opens it @shared", async ({
  page,
}) => {
  const name = unique("Wading Birds");
  const birds = subreddit();
  await page.goto(`/images?${new URLSearchParams({ reddit: `/r/${birds}` })}`);
  await showing(page, `r/${birds}`);
  await button(page, `Add r/${birds} to List`).click();
  await choice(page, "New Feed…").click();
  const dialog = page.getByRole("dialog", { name: "New Feed", exact: true });
  await expect(dialog.getByRole("textbox", { name: "Subreddits" })).toHaveValue(birds);
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Subreddits" }).fill(`${birds}, herons`);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(button(page, name)).toBeVisible();

  // The place menu's feed opens into its subreddits; one opens its page.
  await button(page, name).click();
  await choice(page, name).click();
  await choice(page, `r/${birds}`).click();
  await expect(button(page, `r/${birds}`)).toBeVisible();

  // Its Add to List shows the feed holding it, and choosing the feed again removes it.
  await button(page, `Add r/${birds} to List`).click();
  await expect(choice(page, name)).toHaveAttribute("aria-checked", "true");
  await choice(page, name).click();
  await button(page, `Add r/${birds} to List`).click();
  await expect(choice(page, name)).toHaveAttribute("aria-checked", "false");
});

test("A bookmarked subreddit lists under Subreddits, which offers to remove the one shown @shared", async ({
  page,
}) => {
  const birds = subreddit();
  await page.goto(`/images?${new URLSearchParams({ reddit: `/r/${birds}` })}`);
  await showing(page, `r/${birds}`);
  await button(page, `Add r/${birds} to List`).click();
  await choice(page, "Subreddits").click();
  await button(page, `r/${birds}`).click();
  await choice(page, "Subreddits").click();
  await expect(choice(page, `r/${birds}`)).toBeVisible();
  await choice(page, `Remove r/${birds}`).click();
  await button(page, `Add r/${birds} to List`).click();
  await expect(choice(page, "Subreddits")).toHaveAttribute("aria-checked", "false");
});
