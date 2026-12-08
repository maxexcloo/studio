import type { Page } from "@playwright/test";

import { expect, test, upload } from "./fixtures";
import { civitaiMedia } from "./upstream";

/** Civitai's media host, which the stand-in API names, answers in the browser. */
async function civitaiPictures(page: Page) {
  await page.context().route(`${civitaiMedia}/**`, (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAAAAACw=", "base64"),
    }),
  );
}

const browser = (page: Page) => page.getByRole("dialog", { name: "Civitai", exact: true });

test("Civitai opens from Import, searches loaded models and opens one by its link", async ({
  page,
}) => {
  await civitaiPictures(page);
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Civitai…", exact: true }).click();
  await expect(browser(page).getByRole("button", { name: "Ink Wash" })).toBeVisible();
  // The browser's page is its link, so the listing survives a reload.
  await expect(page).toHaveURL(/civitai=%2Fmodels/);

  const search = browser(page).getByRole("textbox", { name: "Search Loaded Results" });
  if (!(await search.isVisible()))
    await browser(page).getByRole("button", { name: "Search Loaded Results" }).click();
  await search.fill("unrelated");
  await expect(browser(page).getByText("No matches in loaded results.")).toBeVisible();
  await search.fill("ink");
  await expect(browser(page).getByRole("button", { name: "Ink Wash" })).toBeVisible();
  if (await search.isVisible()) await search.fill("");

  await browser(page).getByRole("button", { name: "Ink Wash" }).click();
  await expect(browser(page).getByRole("heading", { name: "Ink Wash" })).toBeVisible();
  await expect(browser(page).getByText(/^ink-wash\.safetensors · \d/)).toBeVisible();
  await expect(browser(page).getByText("inkwash", { exact: true })).toBeVisible();
  await page.reload();
  await expect(browser(page).getByRole("heading", { name: "Ink Wash" })).toBeVisible();
  await browser(page).getByRole("button", { name: "Back", exact: true }).click();
  await expect(browser(page).getByRole("button", { name: "Ink Wash" })).toBeVisible();
});

test("Civitai's filters narrow the listing by type and rating @shared", async ({ page }) => {
  await civitaiPictures(page);
  const asked: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/plugins/civitai/models") asked.push(url);
  });
  await page.goto(`/images?${new URLSearchParams({ civitai: "/models" })}`);
  await browser(page).getByRole("button", { name: "Filter Civitai" }).click();
  await page.getByRole("group", { name: "Type" }).getByText("LoRAs").click();
  await expect.poll(() => asked.at(-1)?.searchParams.getAll("kind")).toEqual(["lora"]);
  await page.getByRole("group", { name: "Rating" }).getByText("PG", { exact: true }).click();
  await expect.poll(() => asked.at(-1)?.searchParams.get("rating")).toBe("1");
  await expect(page).toHaveURL(/types%3Dlora/);
});

test("Civitai opens a media listing filtered by a tag @shared", async ({ page }) => {
  await civitaiPictures(page);
  const asked: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/plugins/civitai/media") asked.push(url);
  });
  await page.goto(`/images?${new URLSearchParams({ civitai: "/images?tag=moss&tagId=77" })}`);
  await expect.poll(() => asked.at(-1)?.searchParams.get("tagId")).toBe("77");
  await browser(page).getByRole("button", { name: "Filter Civitai" }).click();
  await expect(
    page.getByRole("radiogroup", { name: "Tag" }).getByRole("radio", { name: "moss" }),
  ).toBeChecked();
});

test("Civitai adds a model version to Library for administrators @shared", async ({ page }) => {
  await civitaiPictures(page);
  await page.goto(`/images?${new URLSearchParams({ civitai: "/models/7" })}`);
  await browser(page).getByRole("button", { name: "Add to Library", exact: true }).click();
  await expect(
    browser(page).getByRole("button", { name: "In Library", exact: true }),
  ).toBeDisabled();
});

test("Civitai's videos open in a player and Recreate loads the prompt into the composer", async ({
  page,
}) => {
  await civitaiPictures(page);
  await page.goto(`/images?${new URLSearchParams({ civitai: "/videos" })}`);
  const tile = browser(page).getByRole("button", { name: "Video by painter" });
  await expect(tile).toBeVisible();
  // Tiles show a still frame; only the opened video plays.
  await expect(browser(page).locator("video")).toHaveCount(0);
  await tile.click();
  const viewer = page.getByRole("dialog", { name: "Video by painter" });
  await expect(viewer.locator("video")).toHaveCount(1);
  await viewer.getByRole("button", { name: "Recreate", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/videos/);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "a heron in ink wash",
  );
});

test("Civitai saves a creator's page and opens it from Lists @shared", async ({ page }) => {
  await civitaiPictures(page);
  const creator = new URLSearchParams({ username: "painter", sort: "Newest", period: "AllTime" });
  await page.goto(`/images?${new URLSearchParams({ civitai: `/videos?${creator}` })}`);
  const bookmark = browser(page).getByRole("button", {
    name: "Bookmark painter's Videos",
    exact: true,
  });
  if ((await bookmark.getAttribute("aria-pressed")) !== "true") await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-pressed", "true");
  await page.goto(`/images?${new URLSearchParams({ civitai: "/models" })}`);
  await browser(page).getByRole("button", { name: "Lists", exact: true }).click();
  await page.getByRole("button", { name: "Creators", exact: true }).click();
  await page
    .getByRole("row", { name: "painter's Videos" })
    .getByRole("button", { name: "painter's Videos", exact: true })
    .click();
  await expect(page).toHaveURL(
    /civitai=%2Fvideos%3Fsort%3DNewest%26period%3DAllTime%26username%3Dpainter/,
  );
});

test("Civitai bookmarks a model and opens it from Lists @shared", async ({ page }) => {
  await civitaiPictures(page);
  await page.goto(`/images?${new URLSearchParams({ civitai: "/models/7" })}`);
  const bookmark = browser(page).getByRole("button", { name: "Bookmark Ink Wash", exact: true });
  if ((await bookmark.getAttribute("aria-pressed")) !== "true") await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-pressed", "true");
  await browser(page).getByRole("button", { name: "Home", exact: true }).click();
  await browser(page).getByRole("button", { name: "Lists", exact: true }).click();
  await page.getByRole("button", { name: "Models", exact: true }).click();
  await page
    .getByRole("row", { name: "Ink Wash" })
    .getByRole("button", { name: "Ink Wash", exact: true })
    .click();
  await expect(browser(page).getByRole("heading", { name: "Ink Wash" })).toBeVisible();
});

test("Civitai's listing stays where it was scrolled as further pages arrive", async ({ page }) => {
  await civitaiPictures(page);
  // Later pages wait until the listing is scrolled, so they arrive below a view that has moved.
  let release!: () => void;
  const scrolledAway = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/plugins/civitai/media?**", async (route) => {
    if (new URL(route.request().url()).searchParams.has("cursor")) await scrolledAway;
    await route.continue();
  });
  await page.goto(`/images?${new URLSearchParams({ civitai: "/images?username=prolific" })}`);
  const list = browser(page).getByRole("list", { name: "Images" });
  await expect(list.getByRole("listitem").first()).toBeVisible();
  const scroller = browser(page)
    .locator("[data-scroll-owner]")
    .filter({ has: page.getByRole("list", { name: "Images" }) });
  const height = () => scroller.evaluate((element) => element.scrollHeight);
  const before = await height();
  const scrolled = await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight - element.clientHeight;
    return element.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
  release();
  await expect.poll(height).toBeGreaterThan(before);
  // Within a pixel, as fractional positions round; a pull to the loader moves it by a screen.
  const after = await scroller.evaluate((element) => element.scrollTop);
  expect(Math.abs(after - scrolled)).toBeLessThanOrEqual(1);
});

test.describe(() => {
  // Playwright's routes don't see a service worker's requests in WebKit.
  test.use({ serviceWorkers: "block" });
  test("A Civitai image becomes a composer reference once imported", async ({ page, request }) => {
    await civitaiPictures(page);
    // Studio's server can't reach the stand-in's picture host, so the import answers with an upload.
    const id = await upload(request, "civitai-heron.png", [40, 90, 160]);
    const imported = await (await request.get(`/api/media/${id}`)).json();
    let imports = 0;
    await page.route("**/api/media/import/url", (route) => {
      imports++;
      return route.fulfill({ json: imported });
    });
    await page.goto(`/images?${new URLSearchParams({ civitai: "/images" })}`);
    await browser(page).getByRole("button", { name: "Image by painter" }).first().click();
    const viewer = page.getByRole("dialog", { name: "Image by painter" });
    await viewer.getByRole("button", { name: "Reference in Composer", exact: true }).click();
    await expect(page.getByRole("button", { name: "Edit Image", exact: true })).toBeVisible();
    expect(imports).toBe(1);
  });
});
