import type { Page } from "@playwright/test";

import { expect, isPhone, test } from "./fixtures";
import { touchDrag } from "./helpers";
import { browser, civitaiPictures, civitaiViewer, openSource, showTab } from "./helpers-browse";
import { civitaiMedia } from "./upstream";

const swipe = (page: Page, leftwards: boolean) =>
  touchDrag(page, leftwards ? [340, 400] : [50, 400], leftwards ? [50, 400] : [340, 400]);
/** The video in the slide shown and how many wait in the slides beside it. */
const videos = (page: Page) =>
  page.evaluate(() => ({
    shown: document.querySelector(".pswp__item[aria-hidden='false'] video")?.getAttribute("src"),
    beside: document.querySelectorAll(".pswp__item[aria-hidden='true'] video").length,
  }));

test.beforeEach(({ page }) => test.skip(!isPhone(page), "Desktop steps with its arrows"));

test("A swipe steps Civitai's viewer through its videos, the next ones ready beside it", async ({
  page,
}) => {
  await civitaiPictures(page);
  // WebKit stalls on a clip answered here, so each fails to load as its slide waits.
  await page.route(`${civitaiMedia}/*.mp4*`, (route) => route.abort());
  await page.route("**/api/plugins/civitai/media?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const first = json.items?.[0];
    if (first)
      json.items = Array.from({ length: 6 }, (_, i) => ({
        ...first,
        id: 1000 + i,
        url: `${first.url}?clip=${i}`,
      }));
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Videos");
  await browser(page).locator("[data-tile] a").first().click();
  await expect(civitaiViewer(page)).toBeAttached();
  await expect.poll(async () => (await videos(page)).shown).toContain("clip=0");
  expect((await videos(page)).beside).toBeGreaterThan(0);
  await expect(async () => {
    await swipe(page, true);
    await expect
      .poll(async () => (await videos(page)).shown, { timeout: 1000 })
      .toContain("clip=1");
  }).toPass();
  await expect(page).toHaveURL(/1001/);
  await expect(async () => {
    await swipe(page, false);
    await expect
      .poll(async () => (await videos(page)).shown, { timeout: 1000 })
      .toContain("clip=0");
  }).toPass();
});

test("A viewer opened again from its address steps on through the listing", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).locator("[data-tile] a").first().click();
  await expect(civitaiViewer(page)).toBeAttached();
  const civitai = page.url();
  await page.reload();
  await expect(civitaiViewer(page)).toBeAttached();
  await expect(browser(page).locator("[data-tile]").first()).toBeAttached();
  await expect(async () => {
    await swipe(page, true);
    await expect(page).not.toHaveURL(civitai, { timeout: 1000 });
  }).toPass();

  await openSource(page, "Reddit");
  await browser(page).locator("[data-post] img").first().click();
  await expect(civitaiViewer(page)).toBeAttached();
  const reddit = page.url();
  await page.reload();
  await expect(civitaiViewer(page)).toBeAttached();
  await expect(browser(page).locator("[data-post]").first()).toBeAttached();
  await expect(async () => {
    await swipe(page, true);
    await expect(page).not.toHaveURL(reddit, { timeout: 1000 });
  }).toPass();
});
