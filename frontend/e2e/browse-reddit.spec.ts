import type { Page } from "@playwright/test";

import { expect, isPhone, test, unique } from "./fixtures";
import { browser, importSelected, openSource, pickFromMark } from "./helpers-browse";
import { createChat, openChat } from "./helpers-chat";

// Reddit lists the Redlib stand-in's RSS (redlib.ts), comments included.
const post = (page: Page, title: string) =>
  browser(page).getByRole("button", { name: new RegExp(`^(?:\\d+ )?${title}`) });
const search = (page: Page) =>
  browser(page).getByRole("textbox", { name: "Search Reddit or Paste a Link", exact: true });
const viewer = (page: Page) => page.getByRole("dialog", { name: "Viewer", exact: true });

/** Reddit's places: beside the posts on desktop, in a sheet on phones. */
async function places(page: Page) {
  if (!isPhone(page)) return browser(page).getByRole("navigation", { name: "Places" });
  await browser(page)
    .getByRole("button", { name: /^Places: / })
    .click();
  return page.getByRole("dialog", { name: "Places", exact: true });
}

/** Opens a subreddit whose posts are this run's alone, so what it saves or imports is new. */
async function openOwn(page: Page) {
  const suffix = unique("").trim();
  await openSource(page, "Reddit");
  await search(page).fill(`r/own_${suffix}`);
  await search(page).press("Enter");
  await expect(browser(page).locator(`[data-post=slow4${suffix}]`)).toBeVisible();
  return suffix;
}

async function openPost(page: Page, title: string) {
  await openSource(page, "Reddit");
  await post(page, title).click();
  await expect(viewer(page)).toBeAttached();
}

test("Reddit lists the posts of its front page", async ({ page }) => {
  await openSource(page, "Reddit");
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expect(post(page, "A flock over the bay")).toBeVisible();
});

test("A pasted subreddit link opens it, and a new feed keeps it among the places", async ({
  page,
}) => {
  const birds = unique("birds").replace(" ", "");
  const feed = unique("Herons");
  await openSource(page, "Reddit");
  await search(page).fill(`https://www.reddit.com/r/${birds}/`);
  await search(page).press("Enter");
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await browser(page).getByRole("button", { name: "Add to Feed", exact: true }).click();
  await page.getByRole("menuitem", { name: "New Feed…", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(feed);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    (await places(page)).getByRole("button", { name: new RegExp(`^${feed}(?: 1)?$`) }),
  ).toBeVisible();
});

test("Typing suggests subreddits to jump to @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await search(page).fill("hero");
  await browser(page).getByRole("button", { name: "r/herons 2.4K", exact: true }).click();
  await expect(browser(page).getByText("r/herons", { exact: true }).first()).toBeVisible();
  await expect(browser(page).getByRole("button", { name: "Add to Feed" })).toBeVisible();
});

test("A saved post joins a collection, and leaves it with the rest selected @shared", async ({
  page,
}) => {
  const collection = unique("Waders");
  const own = await openOwn(page);
  const tile = browser(page).locator(`[data-post=slow4${own}]`);
  await tile.getByRole("button", { name: "Save", exact: true }).click();
  await expect(tile.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  await post(page, "A slow egret").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Save to Collection", exact: true }).click();
  await page.getByRole("menuitem", { name: "New Collection…", exact: true }).click();
  await page.getByRole("textbox", { name: "New Collection", exact: true }).fill(collection);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await (await places(page)).getByRole("button", { name: /^Saved/ }).click();
  await browser(page).getByRole("radio", { name: collection, exact: true }).click();
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await post(page, "A slow egret").click();
  await browser(page)
    .getByRole("toolbar", { name: "Selection" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  // The collection goes with its last post, and the post stays in Saved.
  await expect(browser(page).getByRole("radio", { name: collection, exact: true })).toHaveCount(0);
  await expect(tile).toBeVisible();
});

test("A picture's own prompt goes to the composer @shared", async ({ page }) => {
  await openPost(page, "A flock over the bay");
  await page.getByRole("button", { name: "Use Prompt", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "a flock over the bay, dusk",
  );
});

test("Reddit keeps its place while Studio's pages are open @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await (await places(page)).getByRole("button", { name: "Popular", exact: true }).click();
  await pickFromMark(page, "Videos");
  await expect(browser(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitem", { name: "Reddit", exact: true }).click();
  await expect(
    (await places(page)).getByRole("button", { name: "Popular", exact: true }),
  ).toHaveAttribute("aria-current", /./);
});

test("A pasted share link opens its post @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await search(page).fill("https://www.reddit.com/r/birds/s/Heron1x");
  await search(page).press("Enter");
  await expect(viewer(page)).toBeAttached();
});

test("Search lists matching posts @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await search(page).fill("heron");
  await search(page).press("Enter");
  await expect(post(page, "A heron at dawn")).toBeVisible();
});

test("A post opens in the viewer, and its details show the comments @shared", async ({ page }) => {
  await openPost(page, "A heron at dawn");
  // Desktop's Details panel is remembered per account, so it may already show.
  const toggle = page.getByRole("button", { name: "Details", exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(page.getByText("What a patient bird.")).toBeVisible();
  await expect(page.getByText(/^u\/robin · /)).toBeVisible();
  const details = page.getByRole("complementary", { name: "Details" });
  // Open on Reddit opens the configured Redlib.
  await expect(details.getByRole("link", { name: "Open on Reddit" })).toHaveAttribute(
    "href",
    /^http:\/\/[^/]+\/r\/birds\/comments\/heron1$/,
  );
});

test("A gallery post imports all its pictures, then opens in the gallery @shared", async ({
  page,
}) => {
  await openOwn(page);
  await post(page, "A flock over the bay").click();
  await page.getByRole("button", { name: "Import All 2", exact: true }).click();
  await expect(page.getByText("Imported 2 to Images")).toBeVisible();
  await expect(page.getByRole("button", { name: "All Imported", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "View in Gallery", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images\/\d+$/);
});

test("A failed import says why", async ({ page }) => {
  await openPost(page, "A heron long gone");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText(/Could not download Reddit media/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Import", exact: true })).toBeEnabled();
});

test("Selected posts import together", async ({ page }) => {
  await openSource(page, "Reddit");
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await post(page, "A heron at dawn").click();
  await post(page, "A slow egret").click();
  await importSelected(page);
  await expect(page.getByText("Imported 2 posts to Images")).toBeVisible();
});

test("Recreate imports the picture shown and opens the composer", async ({ page }) => {
  await openPost(page, "A heron at dawn");
  await page.getByRole("button", { name: "Recreate", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/create$/);
});

test("Studio's mark switches to Civitai and leaves the browser for a page @shared", async ({
  page,
}) => {
  await openSource(page, "Reddit");
  await pickFromMark(page, "Civitai");
  await expect(browser(page).getByRole("textbox", { name: "Search Civitai" })).toBeVisible();
  await pickFromMark(page, "Videos");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/videos$/);
});

test("The narrowest phones open Browse from Account and return to the same place", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Wider screens keep the mark's menu");
  await page.setViewportSize({ width: 360, height: 780 });
  const { id, title } = await createChat(request, "Browsed From");
  await openChat(page, { id, title });
  await page.addStyleTag({ content: ".page-stack { min-height: 3000px !important }" });
  const down = () => page.evaluate(() => scrollY);
  await expect(async () => {
    await page.evaluate(() => scrollTo(0, 300));
    await page.waitForTimeout(100);
    expect(await down()).toBe(300);
  }).toPass();
  const account = page.getByRole("button", { name: "Account", exact: true });
  await account.click();
  await page.getByRole("menuitem", { name: "Reddit", exact: true }).click();
  await expect(browser(page)).toBeVisible();
  await pickFromMark(page, "Chat");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  expect(await down()).toBe(300);
  await account.click();
  await page.getByRole("menuitem", { name: "Civitai", exact: true }).click();
  await pickFromMark(page, "Library");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/library/);
});

test("Reddit's address follows the source shown and goes with Back @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await expect(page).toHaveURL(/\/images\?reddit$/);
  await pickFromMark(page, "Civitai");
  await expect(page).toHaveURL(/\/images\?civitai$/);
  await page.goBack();
  await expect(browser(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
});
