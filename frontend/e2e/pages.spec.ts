import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { closeViewer, tile, viewerReady } from "./helpers";
import { createChat, messageBox, openChat } from "./helpers-chat";

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });

test("Returning to the chat list and reopening the chat keeps its draft and history", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Desktop shows the list beside the chat");
  const { id, title } = await createChat(request, "Swiped Back");
  await openChat(page, { id, title });
  const draft = unique("A draft kept across views");
  await messageBox(page).fill(draft);
  const entries = await page.evaluate(() => history.length);
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole("textbox", { name: "Search Chats", exact: true })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("button", { name: new RegExp(`^${title}`) })
    .click();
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

test("Code a newer release removed reloads once, then offers the update @shared", async ({
  page,
}) => {
  await page.route(/\/assets\/settings-[^/]*\.js$/, (route) => route.abort());
  // Counted as requests, since the first load can reload before its load event.
  const loads: string[] = [];
  page.on("request", (r) => r.isNavigationRequest() && loads.push(r.url()));
  await open(page, "/settings");
  await expect(page.getByText("A new version of Studio is ready.").first()).toBeVisible();
  await expect(page.getByText(/module/i)).toHaveCount(0);
  expect(loads.length).toBe(2);
});
