import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "../fixtures";
import { chooseView, closeViewer, tile, viewerReady } from "./helpers";

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });

/** A one-finger sideways swipe at a height, through Chromium's touch input. */
async function swipe(page: Page, leftwards: boolean, y: number) {
  const cdp = await page.context().newCDPSession(page);
  const [from, to] = leftwards ? [340, 50] : [50, 340];
  const touch = (x: number) => [{ x, y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touch(from) });
  for (let i = 1; i <= 10; i++)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: touch(from + ((to - from) * i) / 10),
    });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test("A sideways swipe moves between pages, except where cards take it", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(!isPhone(page), "Desktop has no pager swipe");
  // WebKit offers no way to drive a native touch scroll.
  test.skip(browserName !== "chromium", "Touch swipes need Chromium's input");
  const [id] = (await generate(request, { prompt: unique("A swiped lighthouse") })).results;
  await open(page, "/images");
  await expect(tile(page, id!)).toBeVisible();
  // Across the tiles, then the page's toolbar row, clear of any card that a swipe would judge.
  await swipe(page, true, (await tile(page, id!).boundingBox())!.y + 20);
  await expect(page).toHaveURL(/\/videos$/);
  await swipe(page, false, 80);
  await expect(page).toHaveURL(/\/images$/);

  await chooseView(page, "Review");
  await swipe(page, true, 80);
  await expect(tab(page, "Images")).toHaveAttribute("aria-selected", "true");
  await chooseView(page, "All Images");

  await tab(page, "Dream").click();
  await expect(page).toHaveURL(/\/dream$/);
  await swipe(page, false, 80);
  await expect(tab(page, "Dream")).toHaveAttribute("aria-selected", "true");
});

test.describe("on iOS", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });

  test("tabs and the viewer add no history for the edge swipe to go back into", async ({
    page,
    request,
  }) => {
    test.skip(!isPhone(page), "Desktop keeps history for browser Back");
    const [id] = (await generate(request, { prompt: unique("A single-entry harbour") })).results;
    await open(page, "/images");
    await expect(tile(page, id!)).toBeVisible();
    // WebKit may still be settling the first load, which a read can race.
    let entries = 0;
    await expect(async () => void (entries = await page.evaluate(() => history.length))).toPass();
    await tab(page, "Videos").click();
    await expect(page).toHaveURL(/\/videos$/);
    await tab(page, "Images").click();
    await tile(page, id!).click();
    await viewerReady(page);
    await closeViewer(page);
    expect(await page.evaluate(() => history.length)).toBe(entries);
  });
});
