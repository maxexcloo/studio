import type { Page } from "@playwright/test";

import { expect, isPhone, test } from "./fixtures";
import { browser, civitaiPictures, civitaiViewer, openSource, showTab } from "./helpers-browse";

const tiles = "[data-tile], [data-post]";

/** Where the listing is scrolled to, and a tile across the middle of the screen with its place there. */
const view = (page: Page) =>
  page.evaluate((tiles) => {
    const pane = document.querySelector<HTMLElement>("[data-browse-scroller]");
    const own = pane && getComputedStyle(pane).overflowY !== "visible";
    const tile = [...document.querySelectorAll<HTMLElement>(tiles)].find((el) => {
      const box = el.getBoundingClientRect();
      return box.top < innerHeight / 2 && box.bottom > innerHeight / 2;
    });
    const box = tile?.getBoundingClientRect();
    return {
      top: Math.round(own ? pane.scrollTop : scrollY),
      tile: tile?.dataset.tile ?? tile?.dataset.post,
      at: box && [Math.round(box.left), Math.round(box.top)],
    };
  }, tiles);

async function scrollDown(page: Page) {
  await page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>("[data-browse-scroller]");
    if (pane && getComputedStyle(pane).overflowY !== "visible") pane.scrollTop = 2500;
    else scrollTo(0, 2500);
  });
  await expect.poll(async () => (await view(page)).top).toBe(2500);
}

/** Notes every frame drawn at `path` from here on: how many tiles it had and where it was scrolled. */
const watch = (page: Page, path: string) =>
  page.evaluate(
    ([tiles, path]) => {
      const seen: [number, number][] = [];
      (window as unknown as { seen: typeof seen }).seen = seen;
      const frame = () => {
        const pane = document.querySelector<HTMLElement>("[data-browse-scroller]");
        const own = pane && getComputedStyle(pane).overflowY !== "visible";
        if (location.pathname.endsWith(path!))
          seen.push([
            document.querySelectorAll(tiles!).length,
            Math.round(own ? pane.scrollTop : scrollY),
          ]);
        requestAnimationFrame(frame);
      };
      // After the frame's own work, so each note is what that frame draws.
      requestAnimationFrame(() => queueMicrotask(frame));
    },
    [tiles, path],
  );
const frames = (page: Page) =>
  page.evaluate(() => (window as unknown as { seen: [number, number][] }).seen);

test("Back to a Civitai listing shows it as it was left, at once", async ({ page }) => {
  await civitaiPictures(page);
  await page.route("**/api/plugins/civitai/media?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const first = json.items?.[0];
    if (first)
      json.items = Array.from({ length: 150 }, (_, i) => ({
        ...first,
        id: 1000 + i,
        height: 400 + (i % 5) * 120,
      }));
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await expect(browser(page).locator("[data-tile]").first()).toBeVisible();
  await scrollDown(page);
  await expect.poll(async () => (await view(page)).tile).toBeTruthy();
  const left = await view(page);

  // From an item, opened without the scroll a pointer's click brings.
  await browser(page)
    .locator(`[data-tile="${left.tile}"]`)
    .getByRole("link")
    .first()
    .dispatchEvent("click");
  await expect(civitaiViewer(page)).toBeAttached();
  await page.goBack();
  await expect(civitaiViewer(page)).toHaveCount(0);
  expect(await view(page)).toEqual(left);

  // From another view: no frame without its tiles or away from its place. The tab is pressed
  // without the scroll a pointer's click brings, as the item was.
  await browser(page)
    .getByRole("navigation", { name: "Civitai", exact: true })
    .getByRole("button", { name: "Videos", exact: true })
    .dispatchEvent("click");
  await expect(page).toHaveURL(/\/browse\/civitai\/videos/);
  await watch(page, "/images");
  await page.goBack();
  await expect(page).toHaveURL(/\/browse\/civitai\/images/);
  await expect.poll(async () => (await frames(page)).length).toBeGreaterThan(5);
  for (const [count, top] of await frames(page)) {
    expect(count).toBeGreaterThan(0);
    expect(top).toBe(2500);
  }
  expect(await view(page)).toEqual(left);
});

test("Back to a Reddit listing shows it as it was left, at once", async ({ page }) => {
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const items: { id: string }[] = json.items ?? [];
    const other = route.request().url().includes("birds") ? "b" : "";
    json.items = Array.from({ length: 60 }, (_, i) => ({
      ...items[i % items.length],
      id: other + (i < items.length ? items[i]!.id : `more${i}`),
    }));
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Reddit");
  await expect(browser(page).locator("[data-post]").first()).toBeVisible();
  await scrollDown(page);
  await expect.poll(async () => (await view(page)).tile).toBeTruthy();
  const left = await view(page);

  await browser(page)
    .locator(`[data-post="${left.tile}"]`)
    .getByRole("link", { name: "r/birds", exact: true })
    .dispatchEvent("click");
  await expect(page).toHaveURL(/\/browse\/reddit\/r\/birds/);
  await expect(browser(page).locator("[data-post^=b]").first()).toBeVisible();
  await watch(page, "/reddit/hot");
  await page.goBack();
  await expect(page).toHaveURL(/\/browse\/reddit\/hot/);
  await expect.poll(async () => (await frames(page)).length).toBeGreaterThan(5);
  for (const [count, top] of await frames(page)) {
    expect(count).toBeGreaterThan(0);
    expect(top).toBe(2500);
  }
  expect(await view(page)).toEqual(left);
});

test("More from a post's subreddit closes its viewer or sheet, and one Back returns to the post", async ({
  page,
  browserName,
}) => {
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    for (const p of json.items ?? []) if (p.id === "gone3") p.media = null;
    await route.fulfill({ response: res, json });
  });
  await page.route("**/api/plugins/reddit/posts/gone3*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    if (json.post) json.post.media = null;
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Reddit");
  await showTab(page, "All");
  const sheet = page.getByRole("dialog", { name: "Post", exact: true });
  for (const [title, opened] of [
    ["A heron at dawn", civitaiViewer(page)],
    ["A heron long gone", sheet],
  ] as const) {
    await browser(page)
      .getByRole("link", { name: new RegExp(`^${title}`) })
      .click();
    const bar = title.endsWith("gone") ? sheet : page.locator("[data-chrome]");
    await bar.getByRole("toolbar").getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: /^More from r\// }).click();
    await expect(opened).toHaveCount(0);
    await expect(page).toHaveURL(/\/browse\/reddit\/r\/[^/]+\/hot\?show=all$/);
    // An iPhone keeps no history of its own to step back through.
    if (isPhone(page) && browserName === "webkit") return;
    await page.goBack();
    await expect(opened).toBeAttached();
    await page.goBack();
    await expect(opened).toHaveCount(0);
    await expect(page).toHaveURL(/\/browse\/reddit\/hot\?show=all$/);
  }
});
