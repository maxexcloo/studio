import type { Page } from "@playwright/test";

import { expect, isPhone, open, test, unique } from "./fixtures";
import { pick } from "./helpers";
import {
  browser,
  expectCompact,
  expectPlaceMenu,
  importSelected,
  openSource,
  pickFromMark,
  pickSort,
  placeAction,
  expectTab,
  searchBox,
  selectionBar,
  showTab,
  sortButton,
} from "./helpers-browse";

// Reddit lists the Redlib stand-in's RSS (redlib.ts), comments included. A post links to Reddit,
// and is a toggle while selecting.
const post = (page: Page, title: string) => {
  const name = new RegExp(`^(?:\\d+ )?${title}`);
  return browser(page).getByRole("link", { name }).or(browser(page).getByRole("button", { name }));
};
const search = (page: Page) => searchBox(page, "Search Reddit or Paste a Link");
/** An action in the viewer's bar; the posts beneath name theirs alike. */
const action = (page: Page, name: string) =>
  page.locator("[data-chrome]").getByRole("toolbar").getByRole("button", { name, exact: true });
const viewer = (page: Page) => page.getByRole("dialog", { name: "Viewer", exact: true });

/** Reddit's places, opened from the place's title. */
async function places(page: Page) {
  await browser(page)
    .getByRole("button", { name: /^Places: / })
    .click();
  return page.getByRole("menu", { name: "Places" });
}

/** Opens a subreddit whose posts are this run's alone, so what it saves or imports is new. */
async function openOwn(page: Page) {
  const suffix = unique("").trim();
  await openSource(page, "Reddit");
  await (await search(page)).fill(`r/own_${suffix}`);
  await (await search(page)).press("Enter");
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

test("Reddit's pages list every post with media, every post, or only words and links, pictures or videos, each with its address @shared", async ({
  page,
}) => {
  // One post of the stand-in's without media, and one a video.
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    for (const p of json.items ?? []) {
      if (p.id === "gone3") p.media = null;
      if (p.id === "slow4") p.media = p.media.map((m: object) => ({ ...m, kind: "video" }));
    }
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Reddit");
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expect(post(page, "A heron long gone")).toHaveCount(0);
  await showTab(page, "Posts");
  await expect(page).toHaveURL(/\/browse\/reddit\/hot\?show=posts$/);
  await expect(post(page, "A heron long gone")).toBeVisible();
  await expect(post(page, "A heron at dawn")).toHaveCount(0);
  await showTab(page, "Videos");
  await expect(post(page, "A slow egret")).toBeVisible();
  await expect(post(page, "A heron at dawn")).toHaveCount(0);
  await showTab(page, "Images");
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expect(post(page, "A slow egret")).toHaveCount(0);
  await page.reload();
  await expectTab(page, "Images");
  await showTab(page, "All");
  await expect(page).toHaveURL(/show=all$/);
  await expect(post(page, "A heron long gone")).toBeVisible();
  await expect(post(page, "A slow egret")).toBeVisible();
  await showTab(page, "Media");
  await expect(page).toHaveURL(/\/browse\/reddit\/hot$/);
});

test("A pasted subreddit link opens it, and a new feed keeps it among the places", async ({
  page,
}) => {
  const birds = unique("birds").replace(" ", "");
  const feed = unique("Herons");
  await openSource(page, "Reddit");
  await (await search(page)).fill(`https://www.reddit.com/r/${birds}/`);
  await (await search(page)).press("Enter");
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await browser(page).getByRole("button", { name: "About", exact: true }).click();
  await expect(page.getByText("Birds of every feather")).toBeVisible();
  await page.keyboard.press("Escape");
  await (await placeAction(page, "Add to Feed")).click();
  await page.getByRole("menu").last().getByRole("menuitem", { name: "New Feed…" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(feed);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    (await places(page)).getByRole("menuitemradio", { name: new RegExp(`^${feed}(?: 1)?$`) }),
  ).toBeVisible();
  // Another feed can't take its name, and an entry that names no subreddit is pointed out.
  await page.getByRole("menuitem", { name: "New Feed…", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(feed);
  await page.getByRole("textbox", { name: "Add Subreddits", exact: true }).fill("herons bad!name");
  await expect(page.getByText(`${feed} is already used.`)).toBeVisible();
  await expect(page.getByText("Not a subreddit: bad!name")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
});

test("Typing suggests subreddits to jump to @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await (await search(page)).fill("hero");
  await browser(page).getByRole("option", { name: "r/herons 2.4K", exact: true }).click();
  await expect(browser(page).getByText("r/herons", { exact: true }).first()).toBeVisible();
  await expect(browser(page).getByRole("button", { name: /^Places: r\/herons/ })).toBeVisible();
});

test("A liked post joins a collection, and leaves it with the rest selected @shared", async ({
  page,
}) => {
  const collection = unique("Waders");
  const own = await openOwn(page);
  const tile = browser(page).locator(`[data-post=slow4${own}]`);
  await tile.getByRole("button", { name: "Like", exact: true }).click();
  await expect(tile.getByRole("button", { name: "Undo Like", exact: true })).toBeVisible();
  await post(page, "A slow egret").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to Collection", exact: true }).click();
  await page.getByRole("menuitem", { name: "New Collection…", exact: true }).click();
  await page
    .getByRole("dialog", { name: "New Collection", exact: true })
    .getByRole("textbox", { name: "Name", exact: true })
    .fill(collection);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await (await places(page)).getByRole("menuitemradio", { name: collection, exact: true }).click();
  const chosen = browser(page).getByRole("button", { name: /^Places: / });
  await expect(chosen).toHaveAccessibleName(`Places: ${collection}`);
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await post(page, "A slow egret").click();
  await selectionBar(page).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to Collection", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: collection, exact: true }).click();
  await page.keyboard.press("Escape");
  // The collection goes with its last post, and the post stays in Liked.
  await expect(chosen).toHaveAccessibleName("Places: Liked");
  await expect(tile).toBeVisible();
});

test("Dislike hides a post from the listing; Undo, then Places › Hidden, bring it back", async ({
  page,
}) => {
  test.skip(isPhone(page), "A phone's tiles hold no buttons");
  const own = await openOwn(page);
  const tile = browser(page).locator(`[data-post=slow4${own}]`);
  await tile.getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(tile).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(tile).toBeVisible();
  await tile.getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(tile).toHaveCount(0);
  await (await places(page)).getByRole("menuitem", { name: /^Hidden/ }).click();
  await page.getByRole("menu").last().getByRole("menuitem").first().click();
  await expect(tile).toBeVisible();
});

test("A picture's own prompt goes to the composer over its viewer @shared", async ({ page }) => {
  await openPost(page, "A flock over the bay");
  // In the viewer's ⋯, from what the picture's own file says.
  await page
    .locator("[data-chrome]")
    .getByRole("toolbar")
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Use Prompt", exact: true }).click();
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "a flock over the bay, dusk",
  );
});

test("Recreate's choices import a picture only once one is chosen, and write a prompt for one that came without @shared", async ({
  page,
}) => {
  // The stand-in has no model that reads pictures, so the writing answers from here.
  let written = true;
  // The writing waits to be seen at work.
  let show = () => {};
  const seen = new Promise<void>((done) => (show = done));
  await page.route("**/api/assistant/recreate/*", async (route) => {
    const url = new URL(route.request().url());
    await seen;
    return written
      ? route.fulfill({
          json: {
            mediaId: Number(url.pathname.split("/").at(-1)),
            model: url.searchParams.get("model"),
            prompt: "a slow egret wading at dusk",
            size: "1024x1024",
          },
        })
      : route.fulfill({ status: 400, json: { error: "No text model can read this image" } });
  });
  await openOwn(page);
  // Recreate opens the gallery's own choices; one with no prompt offers Recreate With AI.
  let imports = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/plugins\/reddit\/posts\/[^/]+\/import/.test(r.url()))
      imports++;
  });
  const recreateWithAI = async () => {
    await page.getByRole("menuitem", { name: "More in Recreate", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "More in Recreate Image With AI", exact: true })
      .click();
    expect(imports).toBe(0);
    await pick(page, "Prompt Only");
  };
  await post(page, "A slow egret").click({ button: "right" });
  await recreateWithAI();
  await expect(page.getByText("Writing a prompt…")).toBeVisible();
  show();
  await expect(page).toHaveURL(/\/create$/);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "a slow egret wading at dusk",
  );
  written = false;
  await page.goBack();
  await post(page, "A heron at dawn").click({ button: "right" });
  imports = 0;
  await recreateWithAI();
  await expect(page.getByText("No text model can read this image")).toBeVisible();
});

test("Reddit keeps its place while Studio's pages are open @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  const popular = (await places(page)).getByRole("menuitemradio", { name: "Popular", exact: true });
  // Each place is a link, so it opens in a new tab too.
  await expect(popular).toHaveAttribute("href", "/browse/reddit/r/popular");
  await popular.click();
  await pickFromMark(page, "Studio");
  await expect(browser(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Reddit", exact: true }).click();
  await expect(
    (await places(page)).getByRole("menuitemradio", { name: "Popular", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
});

test("Reddit's Sort lists each ranked sort's times under it, then the sorts that take none @shared", async ({
  page,
}) => {
  await openSource(page, "Reddit");
  await expect(page).toHaveURL(/\/browse\/reddit\/hot$/);
  await expect(sortButton(page)).toHaveText("Hot");
  await sortButton(page).click();
  const times = ["Past Hour", "Today", "This Week", "This Month", "This Year", "All Time"];
  const want = [...times, ...times, "Hot", "New", "Rising"];
  await expect(page.getByRole("menuitemradio")).toHaveText(want);
  await page.keyboard.press("Escape");
  await pickSort(page, "Top", "This Month");
  await expect(page).toHaveURL(/\/browse\/reddit\/top\?t=month$/);
  await expect(sortButton(page)).toHaveText("Top – This Month");
});

test("A pasted share link opens its post @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await (await search(page)).fill("https://www.reddit.com/r/birds/s/Heron1x");
  await (await search(page)).press("Enter");
  await expect(viewer(page)).toBeAttached();
});

test("Search lists matching posts @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await (await search(page)).fill("heron");
  await (await search(page)).press("Enter");
  await expect(post(page, "A heron at dawn")).toBeVisible();
});

test("A post opens in the viewer, and its details show the comments @shared", async ({ page }) => {
  await openPost(page, "A heron at dawn");
  // Desktop's Details panel is remembered per account, so it may already show.
  const toggle = page.getByRole("button", { name: "Details", exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(page.getByText("What a patient bird.")).toBeVisible();
  await expect(page.getByText(/^u\/robin\s*·/)).toBeVisible();
  // A post's link opens the configured Redlib.
  await expect(browser(page).locator("[data-post=heron1] a[data-card]")).toHaveAttribute(
    "href",
    /^http:\/\/[^/]+\/r\/birds\/comments\/heron1$/,
  );
});

test("A post's subreddit and author link to their places in Browse @shared", async ({ page }) => {
  await openPost(page, "A flock over the bay");
  const toggle = page.getByRole("button", { name: "Details", exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  const details = page.getByRole("complementary", { name: "Details" });
  // Origin says where, by whom and when, as the gallery's Details do.
  await expect(details.getByText("Posted", { exact: true })).toBeVisible();
  const sub = details.getByRole("link", { name: "r/birds", exact: true });
  await expect(sub).toHaveAttribute("href", "/browse/reddit/r/birds");
  await details.getByRole("link", { name: "u/heronwatcher", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
  await expect(
    browser(page).getByRole("button", { name: "Places: u/heronwatcher", exact: true }),
  ).toBeVisible();
  // The address follows the place, and opens it too, as a new tab or a reload does.
  await expect(page).toHaveURL(/\/browse\/reddit\/user\/heronwatcher\/submitted\/new$/);
  await page.goto("/images?reddit=r/birds");
  await expect(
    browser(page).getByRole("button", { name: "Places: r/birds", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/browse\/reddit\/r\/birds\/hot$/);
});

test("A Reddit post's link given to Import opens the post in Reddit @shared", async ({ page }) => {
  await open(page, "/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await pick(page, "From URL…");
  await page
    .getByRole("textbox", { name: "URL", exact: true })
    .fill("https://www.reddit.com/r/birds/comments/heron1/post/");
  await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
  await expect(browser(page)).toBeVisible();
  await expect(viewer(page)).toBeAttached();
});

test("A gallery post imports all its pictures, then opens as its run @shared", async ({ page }) => {
  await openOwn(page);
  await post(page, "A flock over the bay").click();
  await action(page, "Import").click();
  await page.getByRole("menuitem", { name: "Import All", exact: true }).click();
  await expect(page.getByText("Imported 2 to Images")).toBeVisible();
  await action(page, "Show Run").click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByText("Run: A flock over the bay")).toBeVisible();
});

test("A failed import says why", async ({ page }) => {
  await openPost(page, "A heron long gone");
  await action(page, "Import").click();
  await expect(page.getByText(/Could not fetch the media/)).toBeVisible();
  await expect(action(page, "Import")).toBeEnabled();
});

test("Selected posts import together", async ({ page }) => {
  await openOwn(page);
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await post(page, "A heron at dawn").click();
  await post(page, "A slow egret").click();
  await importSelected(page);
  await expect(page.getByText("Imported 2 posts to Images")).toBeVisible();
});

test("The viewer keeps one row of Reddit's own actions, named on desktop @shared", async ({
  page,
  isMobile,
}) => {
  await openPost(page, "A heron at dawn");
  const bar = page.locator("[data-chrome]").getByRole("toolbar");
  // Its first part A–Z, then Like, Dislike and ⋯, as its menu lists them. Another test may have
  // imported this post already, which keeps Import's place.
  const shown = (
    await bar
      .getByRole("button")
      .evaluateAll((all) => all.map((b) => b.getAttribute("aria-label") || b.textContent || ""))
  ).map((name) => name.trim());
  expect(shown).toEqual([
    "Animate",
    "Edit",
    shown.includes("Import") ? "Import" : "Show in Gallery",
    "Recreate",
    "Like",
    "Dislike",
    "More",
  ]);
  // Desktop shows each action's name beside its icon; a phone's bar is icons only.
  await expect(bar.getByText("Recreate", { exact: true })).toHaveCount(isMobile ? 0 : 1);
  // One row: every action sits on the same line.
  const tops = await bar
    .getByRole("button")
    .evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
});

test("A post's comments open from the list and sort by New @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await browser(page)
    .locator("article[data-post=heron1]")
    .getByRole("button", { name: "Comments", exact: true })
    .click();
  await expect(viewer(page)).toHaveCount(0);
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("What a patient bird.")).toBeInViewport();
  // Another order asks Redlib for the post's comments sorted that way.
  const sorted = page.waitForRequest(/\/api\/plugins\/reddit\/posts\/heron1\?.*sort=new/);
  await sheet.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "New", exact: true }).click();
  await sorted;
  await expect(sheet.getByText("What a patient bird.")).toBeVisible();
});

test("A feed is renamed and edited from the places menu while it shows", async ({ page }) => {
  const feed = unique("Waders");
  const sub = feed.toLowerCase().replace(" ", "_");
  await openSource(page, "Reddit");
  await (await places(page)).getByRole("menuitem", { name: "New Feed…", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(feed);
  await page.getByRole("textbox", { name: "Add Subreddits", exact: true }).fill(sub);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expectPlaceMenu(page, ["Follow", "Add to Feed", "Edit Feed…"], "Delete Feed");
  await (await placeAction(page, "Rename Feed…")).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(`${feed} Renamed`);
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(
    browser(page).getByRole("button", { name: `Places: ${feed} Renamed` }),
  ).toBeVisible();
  await (await placeAction(page, "Edit Feed…")).click();
  await expect(page.getByRole("dialog", { name: "Edit Feed" })).toBeVisible();
});

test("Studio's mark switches to Civitai, then back to Studio @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await pickFromMark(page, "Civitai");
  await expect(browser(page).getByRole("textbox", { name: "Search Civitai" })).toBeVisible();
  await pickFromMark(page, "Studio");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
});

test("Reddit's address follows the source shown and goes with Back @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  await expect(page).toHaveURL(/\/browse\/reddit\/hot$/);
  await pickFromMark(page, "Civitai");
  await expect(page).toHaveURL(/\/browse\/civitai\/models\?sort=/);
  await page.goBack();
  await expect(browser(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
});

test("Reddit's address names the place, its sort and the post open: a reload keeps them and a pasted address opens them", async ({
  page,
}) => {
  await openSource(page, "Reddit");
  await (await search(page)).fill("r/birds");
  await (await search(page)).press("Enter");
  await expect(page).toHaveURL(/\/browse\/reddit\/r\/birds\/hot$/);
  await pickSort(page, "Top", "This Week");
  await expect(page).toHaveURL(/\/browse\/reddit\/r\/birds\/top\?t=week$/);
  await post(page, "A heron at dawn").click();
  await expect(viewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/browse\/reddit\/r\/birds\/top\/comments\/heron1\?t=week$/);
  await page.reload();
  await expect(viewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/browse\/reddit\/r\/birds\/top\/comments\/heron1\?t=week$/);
  // Back closes the post and leaves its listing, in the sort it had.
  await page.goBack();
  await expect(viewer(page)).toHaveCount(0);
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expect(page).toHaveURL(/\/browse\/reddit\/r\/birds\/top\?t=week$/);
  await page.goto("/browse/reddit/r/birds/search?q=heron&sort=new&t=all");
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expect(await search(page)).toHaveValue("heron");
  await expect(page).toHaveURL(/\/browse\/reddit\/r\/birds\/search\?q=heron&sort=new&t=all$/);
  await page.goBack();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
});

test("Reddit's listing sits under Studio's top bar and the gallery's toolbar, searches and subreddits included", async ({
  page,
}) => {
  await openSource(page, "Reddit");
  await expect(browser(page).locator("article[data-post]").first()).toBeVisible();
  await expectCompact(page);
  await (await search(page)).fill("r/herons");
  await (await search(page)).press("Enter");
  await expect(
    browser(page).getByRole("button", { name: "Places: r/herons", exact: true }),
  ).toBeVisible();
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expectCompact(page);
  await (await search(page)).fill("heron");
  await (await search(page)).press("Enter");
  await expect(browser(page).getByRole("radiogroup", { name: "Search In" })).toBeVisible();
  await expect(post(page, "A heron at dawn")).toBeVisible();
  await expectCompact(page);
});

test("Selecting floats the selection's bar at the foot, and nothing in the list moves", async ({
  page,
}) => {
  await openSource(page, "Reddit");
  const before = await post(page, "A heron at dawn").boundingBox();
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  const bar = browser(page).getByRole("toolbar", { name: "Selection", exact: true });
  await expect(bar).toBeVisible();
  expect(await post(page, "A heron at dawn").boundingBox()).toEqual(before);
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
  await pickFromMark(page, "Studio");
  await expect(page).toHaveURL(/\/images$/);
});

test("A Reddit gallery steps in place with Previous and Next @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  const card = browser(page).locator("article[data-post=flock2]");
  await expect(card.getByText("1 of 2")).toBeVisible();
  await expect(card.getByRole("button", { name: "Previous", exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "Next", exact: true }).click();
  await expect(card.getByText("2 of 2")).toBeVisible();
  await card.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(card.getByText("1 of 2")).toBeVisible();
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
  // The viewer plays it with Studio's own controls, never the browser's.
  await expect(page.locator(".pswp video")).not.toHaveAttribute("controls");
  await expect(page.getByRole("slider", { name: "Position", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Mute|Unmute)$/ })).toBeVisible();
});

test("A Reddit gallery fetches its next picture before it is swiped to", async ({ page }) => {
  let second = "";
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const gallery = json.items?.find((p: { media?: unknown[] }) => (p.media?.length ?? 0) > 1);
    second = gallery?.media[1].thumbnail ?? second;
    await route.fulfill({ response: res, json });
  });
  const asked: string[] = [];
  page.on("request", (r) => asked.push(new URL(r.url()).pathname + new URL(r.url()).search));
  await openSource(page, "Reddit");
  await expect.poll(() => second).not.toBe("");
  // Still on its first picture, the second is already asked for.
  await expect(browser(page).getByText("1 of 2", { exact: true })).toBeVisible();
  await expect
    .poll(() => asked.some((path) => second.endsWith(path) || path === second))
    .toBe(true);
});

test("A profile that lists nothing shows its user's posts from a search, and says so @shared", async ({
  page,
}) => {
  await open(page, "/browse/reddit/user/hidden/submitted");
  await expect(
    browser(page).getByText("Found by search, as this profile lists no posts."),
  ).toBeVisible();
  await expect(browser(page).locator("[data-post]").first()).toBeVisible();
  await expect(page).toHaveURL(/\/browse\/reddit\/user\/hidden\/submitted/);
});

test("Reddit's search says which suggestion the arrows are on @shared", async ({ page }) => {
  await openSource(page, "Reddit");
  const field = await search(page);
  await field.fill("heron");
  const options = browser(page)
    .getByRole("listbox", { name: "Suggestions", exact: true })
    .getByRole("option");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await expect(field).toHaveAttribute("aria-expanded", "true");
  await field.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(options.first()).toHaveAttribute("aria-selected", "false");
  await expect(field).toHaveAttribute(
    "aria-activedescendant",
    (await options.nth(1).getAttribute("id"))!,
  );
  await field.press("Escape");
  await expect(options).toHaveCount(0);
  await expect(field).not.toHaveAttribute("aria-activedescendant");
});
