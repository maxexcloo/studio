import type { Page } from "@playwright/test";

import { expect, generate, open, test, unique, upload } from "./fixtures";
import { tab, viewerReady } from "./helpers";
import { createChat } from "./helpers-chat";

/**
 * Goes back, noting what the page shows as each frame is painted until it has changed and settled.
 * `letGo` lets go of what the page waits for, if anything, which the watch counts from.
 */
async function framesBack(page: Page, letGo?: () => Promise<void>) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      const view = document.querySelector(".page-view:not([data-hidden])")!,
        title = [...view.querySelectorAll("h2")].find((e) => e.checkVisibility())?.textContent;
      const now = [
        view.getAttribute("aria-label"),
        ...(title && view.getAttribute("aria-label") === "Chat" ? [title] : []),
        ...(view.childElementCount ? [] : ["empty"]),
        ...(getComputedStyle(view).opacity === "1" ? [] : ["faded"]),
      ].join(" · ");
      if (now !== seen.at(-1)) seen.push(now);
    };
    const look = () => {
      port2.postMessage(0);
      requestAnimationFrame(look);
    };
    look();
  });
  await page.goBack({ waitUntil: "commit" });
  await letGo?.();
  await page.waitForFunction(() => (window as never as { seen: string[] }).seen.length > 1);
  await page.waitForTimeout(700);
  return page.evaluate(() => (window as never as { seen: string[] }).seen);
}

/** Waits until a few more frames have been painted. */
const framesPass = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 3; i++)
      await new Promise((painted) => requestAnimationFrame(() => setTimeout(painted)));
  });

test("Going back draws the page one returns to at once, with no other on the way @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Gone Back To");
  await open(page, `/chat/${chat.id}`);
  await expect(page.getByRole("heading", { name: chat.title })).toBeVisible();
  await tab(page, "Images").click();
  await expect(page).toHaveURL(/\/images$/);
  expect(await framesBack(page)).toEqual(["Images", `Chat · ${chat.title}`]);

  // To one a reload has left to build.
  await open(page, "/images");
  await tab(page, "Dream").click();
  await expect(page).toHaveURL(/\/dream$/);
  await page.reload();
  await expect(page.locator('.page-view[aria-label="Dream"]')).not.toBeEmpty();
  expect(await framesBack(page)).toEqual(["Dream", "Images"]);
});

test("Going back before the composer's code has loaded still draws the page at once @shared", async ({
  page,
}) => {
  await open(page, "/images");
  await tab(page, "Dream").click();
  await expect(page).toHaveURL(/\/dream$/);
  // Going back to a gallery waits for this code, which a reload leaves to load again.
  const read = Promise.withResolvers<void>();
  await page.route(/\/assets\/dock-[^/]*\.js$/, async (route) => {
    await read.promise;
    await route.continue();
  });
  await page.reload();
  await expect(page.locator('.page-view[aria-label="Dream"]')).not.toBeEmpty();
  const frames = await framesBack(page, async () => {
    await expect(page).toHaveURL(/\/images$/);
    // It comes only once frames have been painted since.
    await framesPass(page);
    read.resolve();
  });
  expect(frames).toEqual(["Dream", "Images"]);
});

test("Going back while the gallery's visit is being saved still draws the page at once @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Gone Back To");
  // Something new, so the visit has a time to save.
  await upload(request, `${unique("New")}.png`, [120, 90, 60]);
  await open(page, `/chat/${chat.id}`);
  await expect(page.getByRole("heading", { name: chat.title })).toBeVisible();
  // The change of page waits for a save under way.
  const saved = Promise.withResolvers<void>();
  await page.route("**/api/preferences", async (route) => {
    await saved.promise;
    await route.continue();
  });
  const saving = page.waitForRequest(
    (r) => r.method() === "PATCH" && !!r.postData()?.includes("seenImages"),
  );
  await tab(page, "Images").click();
  await saving;
  const frames = await framesBack(page, async () => {
    await framesPass(page);
    saved.resolve();
  });
  expect(frames).toEqual(["Images", `Chat · ${chat.title}`]);
});

test("A viewer reloaded over a chat keeps that chat beneath it @shared", async ({
  page,
  request,
}) => {
  const [media] = (await generate(request, { prompt: unique("Seen over a chat") })).results;
  const chat = await createChat(request, "Kept Beneath");
  await open(page, `/images/${media}?from=${encodeURIComponent(`/chat/${chat.id}`)}&ids=${media}`);
  await viewerReady(page);
  const title = page.locator('.page-view[aria-label="Chat"] h2').first();
  await expect(title).toHaveText(chat.title);
});
