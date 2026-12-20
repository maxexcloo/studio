import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { closeViewer, tile, touchDrag, viewerReady } from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";
import { showCard } from "./helpers-dream";

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });
const left = (page: Page, y = 400) => touchDrag(page, [330, y], [60, y]);
/**
 * A swipe that pauses before lifting. Chromium spends the first tap after a flick on stopping it,
 * even one the page handled, so a tap follows one of these.
 */
async function carried(page: Page, from: number, to: number, y: number) {
  const lift = await touchDrag(page, [from, y], [to, y], true);
  await page.waitForTimeout(150);
  await lift();
}
const right = (page: Page, y = 400) => touchDrag(page, [60, y], [330, y]);
/** Where a page's section sits across the screen. */
const across = (page: Page, name: string) =>
  page
    .locator(`.page-view[aria-label="${name}"]`)
    .evaluate((e) => Math.round(e.getBoundingClientRect().x));
/** Makes the shown page taller than the screen whatever it holds. */
const tall = (page: Page) =>
  page.addStyleTag({ content: ".page-stack { min-height: 3000px !important }" });
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);
/** Nothing a swipe sets stays behind it. */
const clean = (page: Page) =>
  expect(page.locator('.page-view[data-peek], .page-view[style*="translate"]')).toHaveCount(0);

test.beforeEach(({ page }) => {
  test.skip(!isPhone(page), "Swipes between pages are a touch screen's");
});

test("Swiping sideways moves between the pages and stops at each end", async ({ page }) => {
  await open(page, "/images");
  await expect(page.locator('[role="button"][data-id]:not([inert] *)').first()).toBeVisible();
  for (const [name, path] of [
    ["Videos", "videos"],
    ["Audio", "audio"],
    ["Dream", "dream"],
  ] as const) {
    await left(page);
    await expect(page).toHaveURL(new RegExp(`/${path}$`));
    await expect(tab(page, name)).toHaveAttribute("aria-selected", "true");
    await clean(page);
  }
  // Nothing lies past Dream, whose toolbar swipes as its card doesn't.
  await left(page, 84);
  await expect(page).toHaveURL(/\/dream$/);
  await clean(page);
  await right(page, 84);
  await expect(page).toHaveURL(/\/audio$/);
});

test("A chat lies between its list and Iterate", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Swiped Along");
  await openChat(page, { id, title });
  await left(page, 300);
  await expect(page).toHaveURL(/\/iterate$/);
  await right(page, 300);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await right(page, 300);
  await expect(page).toHaveURL(/\/chat$/);
  await right(page, 300);
  await expect(page).toHaveURL(/\/chat$/);
  await clean(page);
});

test("Slanted, short and edge swipes leave the page where it is", async ({ page }) => {
  await open(page, "/images");
  await expect(page.locator('[role="button"][data-id]:not([inert] *)').first()).toBeVisible();
  await touchDrag(page, [300, 300], [180, 480]);
  await touchDrag(page, [385, 400], [60, 400]);
  await touchDrag(page, [5, 400], [330, 400]);
  // Stopped before lifting, so it isn't a flick.
  const lift = await touchDrag(page, [300, 400], [240, 400], true);
  await page.waitForTimeout(150);
  await lift();
  await clean(page);
  await expect(page).toHaveURL(/\/images$/);
});

test("What drags sideways itself keeps its swipes", async ({ page, request }) => {
  // A wide code block scrolls.
  const { id, title } = await createChat(request, "Wide Code");
  await openChat(page, { id, title });
  await say(page, `fixture:reply \`\`\`ts\nconst line = "${"wide ".repeat(60)}";\n\`\`\``);
  const code = log(page).locator("pre").last();
  await expect(code).toBeVisible();
  await expect(log(page)).not.toHaveAttribute("aria-busy", "true");
  const block = (await code.boundingBox())!;
  await left(page, block.y + block.height / 2);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  // The message box keeps its caret and selection.
  const box = (await page.getByRole("textbox", { name: /message/i }).boundingBox())!;
  await left(page, box.y + box.height / 2);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  // Dream's card is judged, not swiped past.
  const card = await showCard(page, request, "image", 2);
  const face = (await card.boundingBox())!;
  await right(page, face.y + face.height / 2);
  await clean(page);
  await expect(page).toHaveURL(/\/dream$/);
});

test("An open viewer or sheet keeps swipes from the pages beneath", async ({ page, request }) => {
  const [media] = (await generate(request, { prompt: unique("A covered page") })).results;
  await open(page, `/images/${media}`);
  await viewerReady(page);
  await left(page);
  await expect(page.locator('.page-view[aria-label="Images"]:not([inert])')).toHaveCount(1);
  await closeViewer(page);
  await open(page, "/create");
  await expect(page.getByRole("dialog", { name: "Composer" })).toBeVisible();
  await left(page, 100);
  await left(page, 700);
  await expect(page).not.toHaveURL(/\/videos$/);
});

test("A tap after a swipe away and back opens a tile", async ({ page, request }) => {
  const [media] = (await generate(request, { prompt: unique("A tapped return") })).results;
  await open(page, "/images");
  await expect(tile(page, media!)).toBeVisible();
  await left(page);
  await expect(page.locator('.page-view[aria-label="Videos"]:not([inert])')).toHaveCount(1);
  await clean(page);
  await carried(page, 60, 330, 400);
  await expect(page).toHaveURL(/\/images$/);
  await tile(page, media!).tap();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
});

test("The pages and the tab indicator follow the finger, then settle", async ({ page }) => {
  await open(page, "/images");
  await expect(page.locator('[role="button"][data-id]:not([inert] *)').first()).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const indicator = () =>
    page.locator("header .tabs__indicator").evaluate((e) => e.getBoundingClientRect().x);
  const rest = await indicator();
  const lift = await touchDrag(page, [330, 400], [200, 400], true);
  await expect.poll(() => across(page, "Images")).toBeLessThan(-90);
  const shown = await across(page, "Images");
  expect(await across(page, "Videos")).toBe(shown + 390);
  expect(await indicator()).toBeGreaterThan(rest + 5);
  // Held still, a drag this short springs back.
  await page.waitForTimeout(150);
  await lift();
  await clean(page);
  await expect.poll(indicator).toBe(rest);
  await expect(page).toHaveURL(/\/images$/);
  await left(page);
  await expect(page).toHaveURL(/\/videos$/);
  await clean(page);
  expect(await across(page, "Videos")).toBe(0);
});

test.describe("On iOS", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  });

  test("Every page swiped to scrolls with the window and goes to the top by the status bar, the top bar and its tab", async ({
    page,
  }) => {
    await open(page, "/chat/new");
    await tall(page);
    for (const name of ["Chat", "Iterate", "Images", "Videos", "Audio", "Dream"]) {
      if (name !== "Chat") await carried(page, 330, 60, 300);
      // Chat's tab took it to the list, which the chat lies beside.
      if (name === "Iterate") {
        await expect(page).toHaveURL(/\/chat\/new$/);
        await carried(page, 330, 60, 300);
      }
      await expect(tab(page, name)).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("html")).toHaveAttribute("data-scroll", "page");
      await clean(page);
      // iOS's status-bar tap scrolls only a document that itself scrolls and bounces.
      expect(
        await page.evaluate(() =>
          [document.documentElement, document.body].map((e) => getComputedStyle(e).overflowY),
        ),
      ).toEqual(["visible", "visible"]);
      const down = async () => {
        await expect(async () => {
          await page.evaluate(() => scrollTo(0, 400));
          expect(await scrollY(page)).toBe(400);
        }).toPass();
        // The page's own restore of its place comes a few frames after it shows.
        await page.waitForTimeout(100);
        await page.evaluate(() => scrollTo(0, 400));
      };
      await down();
      // The status-bar tap.
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForTimeout(50);
      expect(await scrollY(page)).toBe(0);
      await down();
      await tab(page, name).tap();
      await expect.poll(() => scrollY(page), `${name}'s tab`).toBe(0);
      await down();
      // The gap beside the tabs.
      const list = (await page.getByRole("tablist").first().boundingBox())!;
      await page.touchscreen.tap(list.x + list.width + 8, 4);
      await expect.poll(() => scrollY(page), `${name}'s top bar`).toBe(0);
    }
  });

  test("A page swiped away from and back keeps its place", async ({ page }) => {
    // Audio, whose results no other spec adds to.
    await open(page, "/audio");
    await tall(page);
    await page.waitForLoadState("networkidle");
    await expect(async () => {
      await page.evaluate(() => scrollTo(0, 300));
      await page.waitForTimeout(200);
      expect(await scrollY(page)).toBe(300);
    }).toPass();
    await left(page);
    await expect(page).toHaveURL(/\/dream$/);
    await expect.poll(() => scrollY(page)).toBe(0);
    await right(page, 84);
    await expect(page).toHaveURL(/\/audio$/);
    await expect.poll(() => scrollY(page)).toBe(300);
  });
});
