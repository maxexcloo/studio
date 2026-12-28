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

test("A followed Civitai creator is one of its places, beside Following, which lists the newest from all of them", async ({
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
  const more = page.locator("[data-chrome]").getByRole("button", { name: "More", exact: true });
  await more.click();
  const followed = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/places/creator/"),
  );
  await page.getByRole("menuitem", { name: `Follow ${creator}`, exact: true }).click();
  await followed;
  await more.click();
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
  await page.getByRole("menuitemradio", { name: creator, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`creator=${creator}`));
  await (await placeAction(page, "Unfollow")).click();
  await expect
    .poll(async () => await (await page.request.get("/api/plugins/civitai/places")).text())
    .not.toContain(creator);
});

test("A saved Civitai model opens itself under Models and its pictures under Images and Videos", async ({
  page,
}) => {
  const name = unique("Reeds");
  await civitaiPictures(page);
  // Named by this run, as the fixture has one model.
  await page.route(/\/api\/plugins\/civitai\/places$/, (route) =>
    route.fulfill({ json: { items: [{ kind: "model", key: "7", name }] } }),
  );
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  const asked = page.waitForRequest((r) => /\/civitai\/media\?.*modelId=7/.test(r.url()));
  await showPlace(page, name);
  await asked;
  await expect(places(page)).toHaveAccessibleName(`Places: ${name}`);
  await showTab(page, "Videos");
  await expect(places(page)).toHaveAccessibleName(`Places: ${name}`);
  await expect(page).toHaveURL(/\/videos\?.*model=7/);
  await showTab(page, "Models");
  await expect(civitaiViewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/models\/7\?/);
  await page.keyboard.press("Escape");
  await expect(civitaiViewer(page)).toHaveCount(0);
  await expect(browser(page).locator("[data-tile]")).toHaveCount(1);
  await expect(places(page)).toHaveAccessibleName(`Places: ${name}`);
  await expect(await placeAction(page, "Unsave Model")).toBeVisible();
});

test("Civitai's Following says when nobody is followed @shared", async ({ page }) => {
  await civitaiPictures(page);
  await page.route("**/api/plugins/civitai/places", (route) =>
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
  await page.getByRole("menuitem", { name: "Add to Collection", exact: true }).click();
  await create(unique("Herons"));
  await places(page).click();
  await create(unique("Egrets"));
  await expect(browser(page).getByText("Empty Collection", { exact: true })).toBeVisible();
});
