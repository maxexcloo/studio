import type { Page } from "@playwright/test";

import { expect, isPhone, test } from "./fixtures";
import {
  browser,
  civitaiPictures,
  civitaiViewer as viewer,
  openSource,
  showTab,
} from "./helpers-browse";

// A real clip, 360 by 640 and under a second long, as the stand-ins serve pictures for videos.
const CLIP = Buffer.from(
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAPREU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggE0TbuMU6uEHFO7a1OsggO77AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAeQAAAAAAABZUrmvZrgEAAAAAAABQ14EBc8WI4o2ZzNcKub6cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JKwggFouoICgJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn+nNzn2PAgGfImUWjh0VOQ09ERVJEh4xMYXZmNjMuMS4xMDJzc9VjwItjxYjijZnM1wq5vmfIoEWjh0VOQ09ERVJEh5NMYXZjNjMuMS4xMDIgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMC40MDAwMDAwMDAAH0O2dUIC54EAo0HGgQAAgBA0AJ0BKmgBgAIARwiFhYiFhIgCAgJ1qgP4AgaGhajD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TlwAP77aJf/PTNeYP8nP/25H+3I/25H/7bCAKO0gQDIAJEFAAUQsAAYABhYL/QX+gYGC/0DAAiABAeHP1uLxNHgzFRRGHP1uLxNHgzFRREAABxTu2uRu4+zgQC3iveBAfGCAbPwgQM=",
  "base64",
);

/** Reddit's first post plays the clip. The post names a wide frame; the clip itself is tall. */
async function clipPost(page: Page) {
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const first = json.items?.find((p: { id: string }) => p.id === "heron1");
    if (first) first.media = [{ ...first.media[0], kind: "video", width: 1280, height: 720 }];
    await route.fulfill({ response: res, json });
  });
  await page.route(/\/api\/plugins\/reddit\/file\//, (route) =>
    route.request().resourceType() === "media"
      ? route.fulfill({ body: CLIP, contentType: "video/webm" })
      : route.continue(),
  );
}

test("A Browse video's controls sit on its picture, whatever size its source names", async ({
  browserName,
  page,
}) => {
  test.skip(browserName === "webkit", "WebKit stalls on a routed video");
  await clipPost(page);
  await openSource(page, "Reddit");
  const card = browser(page).locator("article[data-post=heron1]");
  await card.getByRole("button", { name: "Play", exact: true }).click();
  await card.getByRole("button", { name: "Open in Viewer", exact: true }).click();
  const video = page.locator(".pswp video");
  await expect.poll(async () => (await video.boundingBox())?.width).toBe(360);
  const picture = (await video.boundingBox())!;
  // The row's last button: Back, Play, Forward, then Mute.
  const last = (await page.getByRole("button", { name: /^(Mute|Unmute)$/ }).boundingBox())!;
  // Bottom right of the picture, a little in from its edges.
  expect(last.x).toBeGreaterThan(picture.x + picture.width / 2);
  expect(last.x + last.width).toBeLessThanOrEqual(picture.x + picture.width);
  expect(picture.y + picture.height - (last.y + last.height)).toBeLessThan(40);
  expect(last.y + last.height).toBeLessThanOrEqual(picture.y + picture.height);
  // Redlib names no length, so Details show the clip's own once it has loaded.
  if (!isPhone(page))
    await expect(
      page.getByRole("complementary", { name: "Details", exact: true }).getByText(/^0:0\d$/),
    ).toBeVisible();
});

test("A video tile playing under the mouse stops as it opens in the viewer", async ({ page }) => {
  test.skip(isPhone(page), "Touch never plays a tile on hover");
  // Hover play keeps still under Reduce Motion, which the specs run with.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Videos");
  await browser(page).getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Grid", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  const tile = browser(page).locator("[data-tile]").filter({ hasText: "Video by painter" }).first();
  await tile.hover();
  await expect(tile.locator("video")).toBeAttached();
  await tile.getByRole("link", { name: "Video by painter", exact: true }).click();
  await expect(viewer(page)).toBeAttached();
  await expect(tile.locator("video")).toHaveCount(0);
});

test("A double tap on a video's left third skips it back, on a phone", async ({
  browserName,
  page,
}) => {
  test.skip(!isPhone(page) || browserName !== "chromium", "Chromium phones tap through touch");
  await clipPost(page);
  await openSource(page, "Reddit");
  const card = browser(page).locator("article[data-post=heron1]");
  await card.getByRole("button", { name: "Play", exact: true }).click();
  await card.getByRole("button", { name: "Open in Viewer", exact: true }).click();
  const video = page.locator(".pswp video");
  await expect.poll(async () => (await video.boundingBox())?.width).toBe(360);
  await video.evaluate((v: HTMLVideoElement) => {
    v.pause();
    v.currentTime = 0.3;
  });
  const box = (await video.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 6, box.y + box.height / 3);
  await page.touchscreen.tap(box.x + box.width / 6, box.y + box.height / 3);
  await expect(page.getByText("−5 s", { exact: true })).toBeVisible();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(0);
});
