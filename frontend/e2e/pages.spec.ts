import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { chooseView, closeViewer, swipe, tile, viewerReady } from "./helpers";
import { createChat, messageBox, openChat } from "./helpers-chat";
import { showCard } from "./helpers-dream";

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });

test("A sideways swipe moves between pages, an empty Dream included", async ({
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
  await chooseView(page, "All");

  // The fake Radiance makes no Dream cards, so Dream is empty and swipes like any page.
  await tab(page, "Dream").click();
  await expect(page).toHaveURL(/\/dream$/);
  await swipe(page, false, 300);
  await expect(page).toHaveURL(/\/videos$/);
});

test.describe(() => {
  // Dream's cards come from a route, which a service worker would answer first.
  test.use({ serviceWorkers: "block" });
  test("A sideways swipe on a card judges it rather than turning the page", async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(!isPhone(page), "Desktop has no pager swipe");
    test.skip(browserName !== "chromium", "Touch swipes need Chromium's input");
    const front = await showCard(page, request, "image", 2);
    const box = (await front.boundingBox())!;
    await swipe(page, false, box.y + box.height / 2);
    await expect(page.locator("[class*='touch-none'] > :not([inert])").first()).toContainText(
      "A swiped card 2",
    );
    await expect(page).toHaveURL(/\/dream$/);
  });
});

test("A swipe onto Chat opens the chat it shows, and swipes in Chat move between the chat, its list and Images", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(!isPhone(page), "Desktop has no pager swipe");
  test.skip(browserName !== "chromium", "Touch swipes need Chromium's input");
  const { id, title } = await createChat(request, "Swiped Onto");
  await openChat(page, title);
  await tab(page, "Images").click();
  await expect(page).toHaveURL(/\/images$/);
  await swipe(page, false, 80);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await swipe(page, false, 300);
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole("textbox", { name: "Search Chats", exact: true })).toBeVisible();
  await swipe(page, true, 300);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await expect(tab(page, "Chat")).toHaveAttribute("aria-selected", "true");
  await swipe(page, true, 300);
  await expect(page).toHaveURL(/\/images$/);
});

test("A swipe back to the chat list and forward again keeps the chat, its draft and history", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(!isPhone(page), "Desktop shows the list beside the chat");
  test.skip(browserName !== "chromium", "Touch swipes need Chromium's input");
  const { id, title } = await createChat(request, "Swiped Back");
  await openChat(page, title);
  const draft = unique("A draft kept across swipes");
  await messageBox(page).fill(draft);
  const entries = await page.evaluate(() => history.length);
  await swipe(page, false, 300);
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole("textbox", { name: "Search Chats", exact: true })).toBeVisible();
  await swipe(page, true, 300);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(messageBox(page)).toHaveValue(draft);
  expect(await page.evaluate(() => history.length)).toBe(entries);
});

test.describe("in the installed iOS app", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });
  test.beforeEach(({ page }) =>
    page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true })),
  );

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
