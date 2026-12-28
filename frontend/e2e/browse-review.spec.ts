import type { Page } from "@playwright/test";

import { expect, open, test, unique } from "./fixtures";
import { browser, civitaiPictures, openSource, searchBox, showTab } from "./helpers-browse";

test("Civitai's Images Review swipes through items to skip, dislike and undo @shared", async ({
  page,
}) => {
  await civitaiPictures(page);
  // Give this run two unjudged image IDs of its own so parallel specs' likes never hide them.
  const baseId = 900_000 + Math.floor(Math.random() * 90_000);
  await page.route("**/api/plugins/civitai/media?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const first = json.items?.[0];
    if (first)
      json.items = [
        { ...first, id: baseId },
        { ...first, id: baseId + 1 },
      ];
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Civitai");
  // Models has no Review deck.
  await expect(browser(page).getByRole("button", { name: "Review", exact: true })).toHaveCount(0);
  await showTab(page, "Images");
  const reviewBtn = browser(page).getByRole("button", { name: "Review", exact: true });
  await expect(reviewBtn).toBeVisible();
  await reviewBtn.click();
  await expect(reviewBtn).toHaveAttribute("aria-pressed", "true");

  const skip = browser(page).getByRole("button", { name: "Skip", exact: true });
  const dislike = browser(page).getByRole("button", { name: "Dislike", exact: true });
  const undo = browser(page).getByRole("button", { name: "Undo", exact: true }).last();
  await expect(skip).toBeVisible();
  // A double tap likes the card without Full Screen, which hides the bar, and Skip keeps that like.
  const like = browser(page).getByRole("button", { name: "Like", exact: true });
  await browser(page)
    .locator("[class*='isolate touch-none'] > :not([aria-hidden])")
    .first()
    .locator("img")
    .last()
    .dblclick();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  // Longer than a single tap waits.
  await page.waitForTimeout(400);
  await expect(skip).toBeVisible();
  const saved = page.waitForRequest((r) => r.method() !== "GET" && r.url().includes("civitai"));
  await skip.click();
  await saved;
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await dislike.click();
  await expect(browser(page).getByText("All Caught Up", { exact: true })).toBeVisible();

  await browser(page).getByRole("button", { name: "Undo", exact: true }).first().click();
  await expect(skip).toBeVisible();
  await undo.click();
  await expect(
    browser(page).getByRole("button", { name: "Details", exact: true }).first(),
  ).toBeVisible();
  await reviewBtn.click();
  await expect(reviewBtn).toHaveAttribute("aria-pressed", "false");
});

test("Reddit's Review deck swipes media posts to like, dislike, skip and undo @shared", async ({
  page,
}) => {
  const suffix = unique("").trim();
  await openSource(page, "Reddit");
  const search = await searchBox(page, "Search Reddit or Paste a Link");
  await search.fill(`r/own_${suffix}`);
  await search.press("Enter");
  await expect(browser(page).locator(`[data-post=slow4${suffix}]`)).toBeVisible();

  // Posts-only text listings have no Review deck.
  await showTab(page, "Posts");
  await expect(browser(page).getByRole("button", { name: "Review", exact: true })).toHaveCount(0);
  await showTab(page, "Media");
  const reviewBtn = browser(page).getByRole("button", { name: "Review", exact: true });
  await expect(reviewBtn).toBeVisible();
  await reviewBtn.click();
  await expect(reviewBtn).toHaveAttribute("aria-pressed", "true");

  const skip = browser(page).getByRole("button", { name: "Skip", exact: true });
  const like = browser(page).getByRole("button", { name: "Like", exact: true });
  const dislike = browser(page).getByRole("button", { name: "Dislike", exact: true });
  await expect(skip).toBeVisible();
  await skip.click();
  await like.click();
  await dislike.click();
  await browser(page).getByRole("button", { name: "Undo", exact: true }).first().click();
  await expect(like).toBeVisible();

  await browser(page).getByRole("button", { name: "Details", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: "Details", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await reviewBtn.click();
  await expect(reviewBtn).toHaveAttribute("aria-pressed", "false");
});

/** A subreddit of `last` pages of one picture each, whose first ask for page `failing` fails. */
async function redditPages(page: Page, last: number, failing = 0) {
  const own = unique("").trim();
  const read: number[] = [];
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const url = new URL(route.request().url());
    const at = Number(url.searchParams.get("after") ?? 1);
    if (at === failing && !read.includes(at)) {
      read.push(at);
      return route.fulfill({ status: 400, json: { error: "Reddit didn't answer" } });
    }
    read.push(at);
    url.searchParams.delete("after");
    const response = await route.fetch({ url: url.href });
    const json = await response.json();
    const picture = json.items.find((p: { media?: { kind: string }[] }) =>
      p.media?.every((m) => m.kind === "image"),
    );
    json.items = [{ ...picture, id: `page${at}${own}` }];
    json.next = at < last ? String(at + 1) : "";
    await route.fulfill({ response, json });
  });
  return read;
}

test("Reddit's Review stops where the grid does, then offers Search More @shared", async ({
  page,
}) => {
  const read = await redditPages(page, 40);
  // Videos of a subreddit of pictures has nothing to show.
  await open(page, "/browse/reddit/r/pics?show=videos");
  const review = browser(page).getByRole("button", { name: "Review", exact: true });
  const more = browser(page).getByRole("button", { name: "Search More", exact: true });
  await expect(more).toBeVisible();
  await review.click();
  await expect(review).toHaveAttribute("aria-pressed", "true");
  await expect(browser(page).getByText("No Matches So Far", { exact: true })).toBeVisible();
  await expect(browser(page).getByText("All Caught Up", { exact: true })).toHaveCount(0);
  expect(Math.max(...read)).toBe(10);
  await more.click();
  await expect.poll(() => Math.max(...read)).toBe(11);
  await expect(more).toBeVisible();
});

test("A page that fails in Review offers Try Again, which carries on to the end @shared", async ({
  page,
}) => {
  await redditPages(page, 2, 2);
  await open(page, "/browse/reddit/r/pics?show=images");
  const again = browser(page).getByRole("button", { name: "Try Again", exact: true });
  await expect(again).toBeVisible();
  await browser(page).getByRole("button", { name: "Review", exact: true }).click();
  const skip = browser(page).getByRole("button", { name: "Skip", exact: true });
  await skip.click();
  await expect(browser(page).getByText("Couldn't load more.", { exact: true })).toBeVisible();
  await again.click();
  await skip.click();
  await expect(browser(page).getByText("All Caught Up", { exact: true })).toBeVisible();
});
