import type { Page } from "@playwright/test";

import { expect, isPhone, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { browser, expectCompact, importSelected, openSource, pickFromMark } from "./helpers-browse";
import { createChat, openChat } from "./helpers-chat";

// Reddit lists the Redlib stand-in's RSS (redlib.ts), comments included. A post links to Reddit,
// and is a toggle while selecting.
const post = (page: Page, title: string) => {
  const name = new RegExp(`^(?:\\d+ )?${title}`);
  return browser(page).getByRole("link", { name }).or(browser(page).getByRole("button", { name }));
};
const search = (page: Page) =>
  browser(page).getByRole("textbox", { name: "Search Reddit or Paste a Link", exact: true });
/** An action in the viewer's bar; the posts beneath name theirs alike. */
const action = (page: Page, name: string) =>
  page.locator("[data-chrome]").getByRole("toolbar").getByRole("button", { name, exact: true });
const viewer = (page: Page) => page.getByRole("dialog", { name: "Viewer", exact: true });

/** Reddit's places, opened from Places in its bar. */
async function places(page: Page) {
  await browser(page).getByRole("button", { name: "Places", exact: true }).click();
  return page.getByRole("navigation", { name: "Places" });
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
  // A phone keeps it under More.
  if (isPhone(page)) {
    await browser(page)
      .locator("header")
      .getByRole("button", { name: "More", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Add to Feed", exact: true }).click();
  } else await browser(page).getByRole("button", { name: "Add to Feed", exact: true }).click();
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
  await page
    .getByRole("dialog", { name: "New Collection", exact: true })
    .getByRole("textbox", { name: "Name", exact: true })
    .fill(collection);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await (await places(page)).getByRole("button", { name: /^Saved/ }).click();
  const chosen = browser(page).getByRole("button", { name: "Collection", exact: true });
  await chosen.click();
  await page.getByRole("menuitemradio", { name: collection, exact: true }).click();
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await post(page, "A slow egret").click();
  await browser(page)
    .getByRole("toolbar", { name: "Selection" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  // The collection goes with its last post, and the post stays in Saved.
  await expect(chosen).toHaveText(/^All Saved/);
  await expect(tile).toBeVisible();
});

test("A picture's own prompt goes to the composer @shared", async ({ page }) => {
  await openPost(page, "A flock over the bay");
  await page
    .getByRole("complementary", { name: "Details" })
    .getByRole("button", { name: "Use Prompt", exact: true })
    .click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "a flock over the bay, dusk",
  );
});

test("Reddit keeps its place while Studio's pages are open @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await (await places(page)).getByRole("button", { name: "Popular", exact: true }).click();
  await pickFromMark(page, "Studio");
  await expect(browser(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Reddit", exact: true }).click();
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

test("A post's subreddit and author link to their places in Browse @shared", async ({ page }) => {
  await openPost(page, "A flock over the bay");
  const toggle = page.getByRole("button", { name: "Details", exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  const details = page.getByRole("complementary", { name: "Details" });
  await expect(
    details.getByText(/^r\/birds · u\/heronwatcher · Gallery of 2 · \w+$/),
  ).toBeVisible();
  await expect(details.locator("time").first()).toHaveAttribute("title", /\d{2}:\d{2}, /);
  const sub = details.getByRole("link", { name: "r/birds", exact: true });
  await expect(sub).toHaveAttribute("href", "?reddit=r/birds");
  await details.getByRole("link", { name: "u/heronwatcher", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
  await expect(
    browser(page).getByRole("heading", { name: "u/heronwatcher", exact: true }),
  ).toBeVisible();
  // The address opens the place too, as a new tab does.
  await page.goto("/images?reddit=r/birds");
  await expect(browser(page).getByRole("heading", { name: "r/birds", exact: true })).toBeVisible();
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
  await action(page, "Import").click();
  await expect(page.getByText(/Could not fetch the media/)).toBeVisible();
  await expect(action(page, "Import")).toBeEnabled();
});

test("Selected posts import together", async ({ page }) => {
  await openSource(page, "Reddit");
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await post(page, "A heron at dawn").click();
  await post(page, "A slow egret").click();
  await importSelected(page);
  await expect(page.getByText("Imported 2 posts to Images")).toBeVisible();
});

test("Recreate in Composer imports the picture shown and opens the composer", async ({ page }) => {
  await openPost(page, "A heron at dawn");
  await action(page, "Recreate").click();
  await pick(page, "Recreate in Composer");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/create$/);
});

test("Animate in the viewer imports the picture shown, then animates its copy", async ({
  page,
}) => {
  await openOwn(page);
  await post(page, "A heron at dawn").click();
  await expect(viewer(page)).toBeAttached();
  const imported = page.waitForResponse(
    (r) => /\/api\/plugins\/reddit\/posts\/[^/]+\/import$/.test(r.url()) && r.ok(),
  );
  await action(page, "Animate").click();
  await pick(page, "Custom…");
  const item = (await (await imported).json()) as { id: number };
  const dialog = page.getByRole("dialog", { name: "Custom Motion" });
  await dialog.getByRole("textbox", { name: "Motion" }).fill("the heron takes off");
  const sent = page.waitForRequest(
    (r) => r.url().endsWith("/api/plugins/chat/animate") && r.method() === "POST",
  );
  await dialog.getByRole("button", { name: "Animate", exact: true }).click();
  // Review Prompt is on by default, so the motion prompt waits for Run.
  await page
    .getByRole("dialog", { name: "Review Prompt" })
    .getByRole("button", { name: "Run", exact: true })
    .click();
  expect((await sent).postDataJSON()).toMatchObject({ ids: [item.id] });
  await expect(action(page, "View in Gallery")).toBeVisible();
});

test("Studio's mark switches to Civitai, then back to Studio @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await pickFromMark(page, "Civitai");
  await expect(browser(page).getByRole("textbox", { name: "Search Civitai" })).toBeVisible();
  await pickFromMark(page, "Studio");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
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
  await pickFromMark(page, "Studio");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  expect(await down()).toBe(300);
  await account.click();
  await page.getByRole("menuitem", { name: "Civitai", exact: true }).click();
  await pickFromMark(page, "Studio");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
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

test("Reddit opens as a feed under a header of two lines, searches and subreddits included", async ({
  page,
}) => {
  await openSource(page, "Reddit");
  await expect(browser(page).locator("article[data-post]").first()).toBeVisible();
  await expectCompact(page);
  await search(page).fill("r/herons");
  await search(page).press("Enter");
  await expect(browser(page).getByRole("heading", { name: "r/herons", exact: true })).toBeVisible();
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expectCompact(page);
  await search(page).fill("heron");
  await search(page).press("Enter");
  await expect(browser(page).getByRole("radiogroup", { name: "Search In" })).toBeVisible();
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expectCompact(page);
});

test("Selecting swaps the bar of controls for the selection's", async ({ page }) => {
  await openSource(page, "Reddit");
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await expect(browser(page).locator("[data-browse-bar]")).toHaveCount(1);
  const bar = browser(page).getByRole("toolbar", { name: "Selection", exact: true });
  await post(page, "A heron at dawn").click();
  await expect(post(page, "A heron at dawn")).toHaveAttribute("aria-pressed", "true");
  await expect(bar.getByText("1 Selected")).toBeVisible();
  await bar.getByRole("button", { name: "Exit Selection", exact: true }).click();
  await expect(bar).toHaveCount(0);
});

test("A phone scrolls Reddit with the window and keeps its header in view", async ({ page }) => {
  test.skip(!isPhone(page), "Desktop scrolls its own pane");
  await openSource(page, "Reddit");
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expect(async () => {
    await page.evaluate(() => scrollTo(0, 300));
    expect(await page.evaluate(() => scrollY)).toBe(300);
  }).toPass();
  expect((await browser(page).locator("header").first().boundingBox())!.y).toBe(0);
  await browser(page).getByRole("button", { name: "Back to Studio", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
});

test("A Reddit gallery steps in place with Previous and Next @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  const card = browser(page).locator("article[data-post=flock2]");
  await expect(card.getByText("1 / 2")).toBeVisible();
  await expect(card.getByRole("button", { name: "Previous", exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "Next", exact: true }).click();
  await expect(card.getByText("2 / 2")).toBeVisible();
  await card.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(card.getByText("1 / 2")).toBeVisible();
});

test("A Reddit video plays in its card, and its corner opens the viewer", async ({ page }) => {
  // The stand-in's first post as a video.
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const first = json.items?.find((p: { id: string }) => p.id === "heron1");
    if (first) first.media = [{ ...first.media[0], kind: "video" }];
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Reddit");
  const card = browser(page).locator("article[data-post=heron1]");
  await card.getByRole("button", { name: "Play", exact: true }).click();
  await expect(card.locator("video")).toBeAttached();
  await expect(card.getByRole("button", { name: /^(Mute|Unmute)$/ })).toBeVisible();
  await expect(viewer(page)).toHaveCount(0);
  await card.getByRole("button", { name: "Open in Viewer", exact: true }).click();
  await expect(viewer(page)).toBeAttached();
  await expect(card.locator("video")).toHaveCount(0);
});
