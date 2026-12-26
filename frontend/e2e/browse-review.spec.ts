import { expect, test, unique } from "./fixtures";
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
  await skip.click();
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
