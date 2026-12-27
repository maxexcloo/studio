import { expect, isPhone, test, unique } from "./fixtures";
import {
  browser,
  civitaiPictures,
  civitaiViewer,
  openSource,
  placeAction,
  places,
  searchBox,
  showPlace,
  showTab,
} from "./helpers-browse";

test("Follow keeps a subreddit among Reddit's places, with one feed of everything followed", async ({
  page,
}) => {
  const [name, other] = [0, 1].map(() => `own_${unique("").trim()}`.toLowerCase());
  await openSource(page, "Reddit");
  const places = browser(page).getByRole("button", { name: /^Places: / });
  // Two, as a lone followed subreddit is its own page and makes no feed.
  for (const sub of [other, name]) {
    const search = await searchBox(page, "Search Reddit or Paste a Link");
    await search.fill(`r/${sub}`);
    await search.press("Enter");
    await expect(browser(page).locator("[data-post]").first()).toBeVisible();
    await (await placeAction(page, "Follow")).click();
    await expect(await placeAction(page, "Unfollow")).toBeVisible();
    await page.keyboard.press("Escape");
    // Its page keeps its own name once followed.
    await expect(places).toHaveAccessibleName(`Places: r/${sub}`);
  }

  await places.click();
  const menu = page.getByRole("menu", { name: "Places" });
  await expect(menu.getByRole("menuitemradio", { name: `r/${name}`, exact: true })).toBeVisible();
  await menu.getByRole("menuitemradio", { name: /^Following/ }).click();
  await expect(places).toHaveAccessibleName("Places: Following");
  await expect(browser(page).locator("[data-post]").first()).toBeVisible();

  if (!isPhone(page)) {
    // A post's menu follows its author too.
    await browser(page).locator("[data-post]").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "More in Like", exact: true }).click();
    const author = page.getByRole("menuitem", { name: /^(Follow|Unfollow) u\/heronwatcher$/ });
    const wanted = (await author.textContent())!.startsWith("Follow");
    await author.click();
    await places.click();
    await expect(
      menu.getByRole("menuitemradio", { name: "u/heronwatcher", exact: true }),
    ).toHaveCount(wanted ? 1 : 0);
    await page.keyboard.press("Escape");
  }

  await places.click();
  await menu.getByRole("menuitemradio", { name: `r/${name}`, exact: true }).click();
  await (await placeAction(page, "Unfollow")).click();
  await expect(await placeAction(page, "Follow")).toBeVisible();
});

test("A followed Civitai creator opens from the places' Following, which lists the newest from all of them", async ({
  page,
}) => {
  const creator = `artist${unique("").trim()}`.replace(/[^\w.-]/g, "");
  await civitaiPictures(page);
  // This run's own creator, so what it follows is new.
  await page.route("**/api/plugins/civitai/media?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    json.items = (json.items ?? []).map((item: object) => ({ ...item, username: creator }));
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).locator("[data-tile] a").first().click();
  await expect(civitaiViewer(page)).toBeAttached();
  const like = page.locator("[data-chrome]").getByRole("button", { name: "Like", exact: true });
  await like.click();
  const followed = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/follows/"),
  );
  await page.getByRole("menuitem", { name: `Follow ${creator}`, exact: true }).click();
  await followed;
  await like.click();
  await expect(
    page.getByRole("menuitem", { name: `Unfollow ${creator}`, exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(civitaiViewer(page)).toHaveCount(0, { timeout: 1000 });
  }).toPass();

  await browser(page)
    .getByRole("button", { name: /^Places: / })
    .click();
  await page.getByRole("menuitemradio", { name: "Following", exact: true }).click();
  await expect(page).toHaveURL(/following=1/);
  await expect(browser(page).locator("[data-tile]").first()).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/following=1/);
  await expect(browser(page).locator("[data-tile]").first()).toBeVisible();

  await browser(page)
    .getByRole("button", { name: /^Places: / })
    .click();
  await page.getByRole("menuitem", { name: "More in Following", exact: true }).click();
  await page.getByRole("menuitemradio", { name: creator, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`creator=${creator}`));
  await (await placeAction(page, "Unfollow")).click();
  await expect
    .poll(async () => (await (await page.request.get("/api/plugins/civitai/follows")).json()).items)
    .not.toContain(creator);
});

test("Civitai's Following says when nobody is followed @shared", async ({ page }) => {
  await civitaiPictures(page);
  await page.route("**/api/plugins/civitai/follows", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await openSource(page, "Civitai");
  await showPlace(page, "Following");
  await expect(browser(page).getByText("Nobody Followed", { exact: true })).toBeVisible();
});

test("A new Civitai collection says it is empty, whatever else is liked @shared", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  const dialog = page.getByRole("dialog", { name: "New Collection", exact: true });
  const create = async (name: string) => {
    await page.getByRole("menuitem", { name: "New Collection…", exact: true }).click();
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toBeHidden();
  };
  const tile = browser(page).getByRole("link", { name: "Image by painter", exact: true });
  await tile.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "More in Like", exact: true }).click();
  await create(unique("Herons"));
  await places(page).click();
  await create(unique("Egrets"));
  await expect(browser(page).getByText("Empty Collection", { exact: true })).toBeVisible();
});
