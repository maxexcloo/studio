import { expect, isPhone, test, unique } from "./fixtures";
import { browser, civitaiPictures, civitaiViewer, openSource, showTab } from "./helpers-browse";

test("Follow keeps a subreddit among Reddit's places, with one feed of everything followed", async ({
  page,
}) => {
  const [name, other] = [0, 1].map(() => `own_${unique("").trim()}`.toLowerCase());
  await openSource(page, "Reddit");
  const search = browser(page).getByRole("textbox", { name: "Search Reddit or Paste a Link" });
  const following = browser(page).getByRole("button", { name: "Following", exact: true });
  const places = browser(page).getByRole("button", { name: /^Places: / });
  // Two, as a lone followed subreddit is its own page and makes no feed.
  for (const sub of [other, name]) {
    await search.fill(`r/${sub}`);
    await search.press("Enter");
    await expect(browser(page).locator("[data-post]").first()).toBeVisible();
    await browser(page).getByRole("button", { name: "Follow", exact: true }).click();
    await expect(following).toHaveAttribute("aria-pressed", "true");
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
    await page.getByRole("menuitem", { name: "Go To", exact: true }).click();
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
  await following.click();
  await expect(browser(page).getByRole("button", { name: "Follow", exact: true })).toBeVisible();
});

test("A followed Civitai creator opens from one button, which lists the newest from all of them", async ({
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
  const details = page.getByRole("button", { name: "Details", exact: true });
  if ((await details.getAttribute("aria-pressed")) !== "true") await details.click();
  const by = page.locator("section", { has: page.getByText("Creator", { exact: true }) });
  await by.getByRole("button", { name: "Follow", exact: true }).click();
  await expect(by.getByRole("button", { name: "Following", exact: true })).toBeVisible();
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(civitaiViewer(page)).toHaveCount(0, { timeout: 1000 });
  }).toPass();

  const button = browser(page).getByRole("button", { name: "Following", exact: true });
  const menu = page.getByRole("menu", { name: "Following" });
  await button.click();
  await menu.getByText("Newest From All", { exact: true }).click();
  await expect(page).toHaveURL(/following=1/);
  await expect(browser(page).locator("[data-tile]").first()).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/following=1/);
  await expect(browser(page).locator("[data-tile]").first()).toBeVisible();

  await button.click();
  await menu.getByText(creator, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`creator=${creator}`));
  await button.click();
  await menu.getByText(`Unfollow ${creator}`, { exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get("/api/plugins/civitai/follows")).json()).items)
    .not.toContain(creator);
});
