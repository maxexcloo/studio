import type { Page } from "@playwright/test";

import { expect, open, test, unique } from "../fixtures";
import { browser, openSource, sheet } from "./helpers-browse";

// Reddit lists the Redlib stand-in's RSS (redlib.ts), comments included.
const post = (page: Page, title: string) =>
  browser(page).getByRole("button", { name: new RegExp(`^(?:\\d+ )?${title}`) });
const search = (page: Page) =>
  browser(page).getByRole("textbox", { name: "Search Reddit or Paste a Link", exact: true });
const subreddit = (page: Page) => browser(page).getByRole("button", { name: /^Subreddit / });

async function openPost(page: Page, title: string) {
  await openSource(page, "Reddit");
  await post(page, title).click();
  const opened = sheet(page, title);
  await expect(opened).toBeVisible();
  return opened;
}

test("Reddit lists the posts of its front page", async ({ page }) => {
  await openSource(page, "Reddit");
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expect(post(page, "A flock over the bay")).toBeVisible();
});

// Parity gap: the Subreddit select does not list the saved subreddit after a reload (#2508 fixes next's selects).
test.fixme("A pasted subreddit link opens that subreddit, and Add to List keeps it for the picker", async ({
  page,
  request,
}) => {
  const birds = unique("birds").replace(" ", "");
  await openSource(page, "Reddit");
  await search(page).fill(`https://www.reddit.com/r/${birds}/`);
  await search(page).press("Enter");
  await expect(subreddit(page)).toHaveAccessibleName(`Subreddit r/${birds}`);
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await browser(page).getByRole("button", { name: "Lists", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to List", exact: true }).click();
  await expect
    .poll(async () => JSON.stringify(await (await request.get("/api/plugins/reddit/feeds")).json()))
    .toContain(birds);

  await page.reload();
  await page.getByRole("button", { name: "Import & Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Reddit…", exact: true }).click();
  await subreddit(page).click();
  await expect(page.getByRole("option", { name: `r/${birds}`, exact: true })).toBeVisible();
});

test("Search lists matching posts @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await search(page).fill("heron");
  await search(page).press("Enter");
  await expect(post(page, "A heron at dawn")).toBeVisible();
});

test("A post's comments show in its sheet, from its feed @shared", async ({ page }) => {
  const opened = await openPost(page, "A heron at dawn");
  await opened.getByRole("button", { name: "Show Comments", exact: true }).click();
  await expect(opened.getByText("What a patient bird.")).toBeVisible();
  await expect(opened.getByText(/^u\/robin · /)).toBeVisible();
});

// Parity gap: importing a Reddit post fails with "Invalid JSON request".
test.fixme("A gallery post imports all its pictures as a run", async ({ page }) => {
  const opened = await openPost(page, "A flock over the bay");
  await opened.getByRole("button", { name: "Import All 2 as a Run", exact: true }).click();
  await expect(page.getByText("Imported 2 to Images")).toBeVisible();
});

// Parity gap: importing a Reddit post fails with "Invalid JSON request".
test.fixme("Importing a post says when it is done", async ({ page }) => {
  const opened = await openPost(page, "A slow egret");
  await opened.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText("Imported to Images")).toBeVisible();
});

// Parity gap: importing a Reddit post fails with "Invalid JSON request".
test.fixme("A failed import says why", async ({ page }) => {
  const opened = await openPost(page, "A heron long gone");
  await opened.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText(/Nothing was imported/)).toBeVisible();
  await expect(opened.getByRole("button", { name: "Import", exact: true })).toBeEnabled();
});

// Parity gap: importing a Reddit post fails with "Invalid JSON request".
test.fixme("Recreate imports the picture shown and opens the composer", async ({ page }) => {
  const opened = await openPost(page, "A heron at dawn");
  await opened.getByRole("button", { name: "Recreate", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/create$/);
});

test("A post opens on Reddit in a new tab @shared", async ({ page }) => {
  const opened = await openPost(page, "A heron at dawn");
  await expect(opened.getByRole("link", { name: "Open on Reddit" })).toHaveAttribute(
    "href",
    "https://www.reddit.com/r/birds/comments/heron1",
  );
});

// Parity gap: importing a gallery post offers no Open Run.
test.fixme("Importing a gallery post offers to open its run", async ({ page }) => {
  const opened = await openPost(page, "A flock over the bay");
  await opened.getByRole("button", { name: "Import All 2 as a Run", exact: true }).click();
  await opened.getByRole("button", { name: "Open Run", exact: true }).click();
});

// Parity gap: posts do not link to Studio's Redlib.
test.fixme("A post opens on Studio's Redlib @shared", async ({ page }) => {
  const opened = await openPost(page, "A heron at dawn");
  await expect(opened.getByRole("link", { name: "Open in Redlib" })).toBeVisible();
});

// Parity gap: there is no Back or Forward between places.
test.fixme("Back and Forward step between places, and Close leaves", async ({ page }) => {
  await openSource(page, "Reddit");
  await expect(browser(page).getByRole("button", { name: "Back", exact: true })).toBeDisabled();
});

// Parity gap: the address ignores the path in ?reddit=, so a subreddit link opens the front page.
test.fixme("A Reddit link opens the subreddit it names @shared", async ({ page }) => {
  await open(page, `/images?${new URLSearchParams({ reddit: "/r/birds" })}`);
  await expect(subreddit(page)).toHaveAccessibleName("Subreddit r/birds");
});

// Parity gap: Import From URL imports the link as a file rather than opening a Reddit post.
test.fixme("Import From URL opens a Reddit post natively, and it imports", async ({ page }) => {
  await openSource(page, "Reddit");
});

// Parity gap: posts do not show generation settings read from their images.
test.fixme("A post whose image carries its generation settings says so @shared", async ({
  page,
}) => {
  const opened = await openPost(page, "A flock over the bay");
  await expect(opened.getByLabel("Generation metadata from Automatic1111")).toBeVisible();
});

// Parity gap: lists have no New Feed, per-feed menu or Remove; Add to List fills one saved feed.
test.fixme("Add to List starts a feed with the subreddit shown @shared", async ({ page }) => {
  await openSource(page, "Reddit");
});
