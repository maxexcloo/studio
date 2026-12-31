import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { closeViewer, shown, tab, tile, touchDrag, viewerReady } from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";
import { showCard } from "./helpers-dream";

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
/** Where a page's content sits across the screen. */
const across = (page: Page, name: string) =>
  page
    .locator(`.page-view[aria-label="${name}"] > *`)
    .evaluate((e) => Math.round(e.getBoundingClientRect().x));
/** Makes each page taller than the screen whatever it holds. */
const tall = (page: Page) =>
  page.addStyleTag({ content: ".page-view > * { min-height: 3000px !important }" });
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);
/** Nothing a swipe sets stays on the shown page; those drawn beside it may wait moved out of view. */
const clean = (page: Page) =>
  expect(
    page.locator(
      '.page-view:not([data-hidden]):is([data-peek], [data-slide]), .page-view[style*="translate"]:not([data-peek])',
    ),
  ).toHaveCount(0);

test.beforeEach(({ page }) => {
  test.skip(!isPhone(page), "Swipes between pages are a touch screen's");
});

test("Swiping sideways moves between the pages and stops at each end", async ({ page }) => {
  await open(page, "/images");
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  // Dream's toolbar swipes as its card doesn't.
  for (const [name, path, y] of [
    ["Videos", "videos", 400],
    ["Dream", "dream", 400],
    ["Storyboards", "storyboard", 84],
  ] as const) {
    await left(page, y);
    await expect(page).toHaveURL(new RegExp(`/${path}$`));
    await expect(tab(page, name)).toHaveAttribute("aria-current", "page");
    await clean(page);
  }
  // Nothing lies past Storyboards.
  await left(page, 300);
  await expect(page).toHaveURL(/\/storyboard$/);
  await clean(page);
  await right(page, 300);
  await expect(page).toHaveURL(/\/dream$/);
});

test("Swiping from Images opens Chat as it was left, which keeps its own swipes", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Swiped Along");
  await openChat(page, { id, title });
  await tab(page, "Images").tap();
  await expect(page).toHaveURL(/\/images$/);
  await right(page, 300);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await clean(page);
  // Chat's own swipes go between its list and what is open (`chat-swipe.spec.ts`).
  await right(page, 300);
  await clean(page);
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  // Iterate is on Chat's page, whose list a phone opens on its sessions.
  await open(page, "/iterate");
  await expect(page).toHaveURL(/\/chat$/);
  await tab(page, "Images").tap();
  await expect(page).toHaveURL(/\/images$/);
  await right(page, 300);
  await expect(page).toHaveURL(/\/chat$/);
  await clean(page);
});

test("Slanted, short and edge swipes leave the page where it is", async ({ page }) => {
  await open(page, "/images");
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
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
  await expect(page.locator('.page-view[aria-label="Images"]:not([data-hidden])')).toHaveCount(1);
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
  await expect(page.locator('.page-view[aria-label="Videos"]:not([data-hidden])')).toHaveCount(1);
  await clean(page);
  await carried(page, 60, 330, 400);
  await expect(page).toHaveURL(/\/images$/);
  await tile(page, media!).tap();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
});

test("The pages and the tab indicator follow the finger, then settle", async ({ page }) => {
  await open(page, "/images");
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const indicator = () =>
    page.locator("header .tabs__indicator").evaluate((e) => e.getBoundingClientRect().x);
  const rest = await indicator();
  const lift = await touchDrag(page, [330, 400], [200, 400], true);
  await expect.poll(() => across(page, "Images")).toBeLessThan(-90);
  const at = await across(page, "Images");
  expect(await across(page, "Videos")).toBe(at + 390 + 16);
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

/** Records where a page's content sits each frame until `recorded` reads it. */
const record = (page: Page, name: string) =>
  page.locator(`.page-view[aria-label="${name}"]`).evaluate((e) => {
    const seen: number[] = [];
    Object.assign(window, { seen });
    const look = () => {
      seen.push(e.getBoundingClientRect().x);
      requestAnimationFrame(look);
    };
    look();
  });
const recorded = (page: Page) => page.evaluate(() => (window as never as { seen: number[] }).seen);

test("The bars stay still as pages slide beneath them, and change over once", async ({ page }) => {
  // Visited before, Dream waits drawn beside Videos.
  await open(page, "/dream");
  await tab(page, "Videos").tap();
  await expect(page).toHaveURL(/\/videos$/);
  await expect(
    page.locator('.page-view[aria-label="Dream"][data-peek] .page-bar').first(),
  ).toBeAttached({ timeout: 15_000 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    const bars = new Set<number>(),
      dock: number[] = [];
    Object.assign(window, { bars, dock });
    const look = () => {
      for (const view of document.querySelectorAll(
        ".page-view[data-front], .page-view:not([data-hidden])",
      ))
        for (const bar of view.querySelectorAll(".page-bar"))
          if (bar.checkVisibility()) bars.add(Math.round(bar.getBoundingClientRect().x));
      const composer = document.querySelector("form[aria-label=Composer]")!.parentElement!;
      const seen = Number(getComputedStyle(composer).opacity);
      if (seen !== dock.at(-1)) dock.push(seen);
      requestAnimationFrame(look);
    };
    look();
  });
  await left(page);
  await expect(page).toHaveURL(/\/dream$/);
  await clean(page);
  // Longer than the composer's own fade.
  await page.waitForTimeout(400);
  const { bars, dock } = await page.evaluate(() => {
    const w = window as never as { bars: Set<number>; dock: number[] };
    return { bars: [...w.bars], dock: w.dock };
  });
  expect(bars).toEqual([0]);
  expect(dock).toEqual([1, 0]);
});

test("A pull past the last page gives way, then bounces back", async ({ page }) => {
  await open(page, "/storyboard");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const lift = await touchDrag(page, [330, 500], [60, 500], true);
  const pulled = await across(page, "Storyboards");
  expect(pulled).toBeLessThan(-60);
  expect(pulled).toBeGreaterThan(-160);
  await record(page, "Storyboards");
  await page.waitForTimeout(150);
  await lift();
  await clean(page);
  await expect(page).toHaveURL(/\/storyboard$/);
  // It passes its place a little before resting there.
  expect(Math.max(...(await recorded(page)))).toBeGreaterThan(0.5);
  expect(await across(page, "Storyboards")).toBe(0);
});

test("A gallery not visited yet is drawn as it is dragged in", async ({ page }) => {
  await open(page, "/videos");
  const tiles = page.locator('.page-view[aria-label="Images"] [data-id]');
  await expect(page.locator('.page-view[aria-label="Images"] > *')).toHaveCount(0);
  const lift = await touchDrag(page, [60, 300], [330, 300], true);
  await expect(page).toHaveURL(/\/videos$/);
  await expect(tiles.first()).toBeInViewport();
  await lift();
  await expect(page).toHaveURL(/\/images$/);
});

test("A gallery a swipe lands on keeps the tiles it slid in with", async ({ page }) => {
  // Without events, as other specs' results arriving would push its tiles out of view.
  await page.route(/\/api\/events/, () => {});
  await open(page, "/videos");
  const tiles = page.locator('.page-view[aria-label="Images"] [data-id]');
  const lift = await touchDrag(page, [60, 400], [330, 400], true);
  await expect(tiles.first()).toBeInViewport();
  await tiles.first().evaluate((tile) => Object.assign(window, { tile }));
  await lift();
  await expect(page).toHaveURL(/\/images$/);
  await clean(page);
  await expect(tiles.nth(1)).toBeVisible();
  expect(await page.evaluate(() => (window as never as { tile: Element }).tile.isConnected)).toBe(
    true,
  );
});

/** Gives Images a listing long enough to scroll far: its own items over and over, under new ids. */
async function longGallery(page: Page) {
  // Without events, as other specs' results arriving would move its tiles.
  await page.route(/\/api\/events/, () => {});
  await page.route(/\/api\/media\?/, async (route) => {
    const response = await route.fetch();
    const list = (await response.json()) as { items: { id: number; kind: string }[] };
    const own = list.items ?? [];
    const items = own.length
      ? Array.from({ length: 240 }, (_, i) => ({ ...own[i % own.length]!, id: 1_000_000 - i }))
      : own;
    await route.fulfill({ response, json: { ...list, items, next: undefined } });
  });
}
/** How many of Images' tiles lie in view, clear of the bars. */
const inView = (page: Page) =>
  page.locator('.page-view[aria-label="Images"] a[data-id]').evaluateAll(
    (all) =>
      all.filter((e) => {
        const box = e.getBoundingClientRect();
        return box.bottom > 120 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
      }).length,
  );
/** Counts Images' tiles in view on each frame it shows until `fewest` reads the least. */
const watchTiles = (page: Page) =>
  page.evaluate(() => {
    const counts: number[] = [];
    Object.assign(window, { counts });
    const look = () => {
      const view = document.querySelector('.page-view[aria-label="Images"]:not([data-hidden])');
      if (view)
        counts.push(
          [...view.querySelectorAll("a[data-id]")].filter((e) => {
            const { bottom, top } = e.getBoundingClientRect();
            return bottom > 120 && top < innerHeight;
          }).length,
        );
      requestAnimationFrame(look);
    };
    look();
  });
const fewest = async (page: Page) => {
  const counts = () => page.evaluate(() => (window as never as { counts: number[] }).counts);
  await expect.poll(async () => (await counts()).length).toBeGreaterThan(5);
  return Math.min(...(await counts()));
};
/** Scrolls the window to `top`, waiting until the page is tall enough to stay there. */
const scrolledTo = (page: Page, top: number) =>
  expect(async () => {
    await page.evaluate((top) => scrollTo(0, top), top);
    await page.waitForTimeout(200);
    expect(await scrollY(page)).toBe(top);
  }).toPass();

test("A gallery swiped to from far down Videos is drawn at its top and all the way down", async ({
  page,
}) => {
  await longGallery(page);
  // As long as many videos make it.
  await open(page, "/videos");
  await page.addStyleTag({
    content: '.page-view[aria-label="Videos"] > * { min-height: 8000px !important }',
  });
  // Further than the rows drawn past the view reach, as anything nearer would hide a wrong place.
  await scrolledTo(page, 6000);
  await watchTiles(page);
  await carried(page, 60, 330, 300);
  await expect(page).toHaveURL(/\/images$/);
  await clean(page);
  expect(await scrollY(page)).toBe(0);
  expect(await fewest(page)).toBeGreaterThan(5);
  for (const top of [1200, 2400, 3600]) {
    await scrolledTo(page, top);
    expect(await inView(page), `${top} px down`).toBeGreaterThan(5);
  }
});

test("A gallery left far down is drawn where it was as a swipe comes back to it", async ({
  page,
}) => {
  await longGallery(page);
  await open(page, "/videos");
  await carried(page, 60, 330, 300);
  await expect(page).toHaveURL(/\/images$/);
  await scrolledTo(page, 6000);
  await carried(page, 330, 60, 400);
  await expect(page).toHaveURL(/\/videos$/);
  await clean(page);
  await expect.poll(() => scrollY(page)).toBe(0);
  await watchTiles(page);
  const lift = await touchDrag(page, [60, 300], [330, 300], true);
  expect(await inView(page)).toBeGreaterThan(5);
  await page.waitForTimeout(150);
  await lift();
  await expect(page).toHaveURL(/\/images$/);
  await clean(page);
  await expect.poll(() => scrollY(page)).toBe(6000);
  expect(await fewest(page)).toBeGreaterThan(5);
  // Its rows still follow the view from there.
  for (const top of [7200, 0]) {
    await scrolledTo(page, top);
    expect(await inView(page), `${top} px down`).toBeGreaterThan(5);
  }
});

test("A gallery whose items are already read is drawn as it is first dragged in", async ({
  page,
}) => {
  await longGallery(page);
  await open(page, "/videos");
  await expect(page.locator('.page-view[aria-label="Images"] > *')).toHaveCount(0);
  // Reaching for its tab reads its code and first page.
  const read = page.waitForResponse(/\/api\/media\?/);
  await tab(page, "Images").dispatchEvent("pointerenter");
  await read;
  await page.waitForLoadState("networkidle");
  await expect(page.locator('.page-view[aria-label="Images"] > *')).toHaveCount(0);
  const lift = await touchDrag(page, [60, 300], [330, 300], true);
  await expect(page).toHaveURL(/\/videos$/);
  await expect.poll(() => inView(page)).toBeGreaterThan(5);
  await lift();
  await expect(page).toHaveURL(/\/images$/);
  await clean(page);
  expect(await inView(page)).toBeGreaterThan(5);
});

test("A finger catches a page on its way and can send it back", async ({ page }) => {
  await open(page, "/images");
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Slowed, so the touch lands mid-slide however slow the machine.
  await page.evaluate(() => {
    const now = performance.now.bind(performance),
      frame = requestAnimationFrame.bind(window),
      start = now();
    const slow = (t: number) => start + (t - start) / 20;
    performance.now = () => slow(now());
    window.requestAnimationFrame = (run) => frame((t) => run(slow(t)));
  });
  await left(page);
  const lifted = await across(page, "Images");
  await expect.poll(() => across(page, "Images")).toBeLessThan(lifted);
  const before = await across(page, "Images");
  expect(before).toBeLessThan(-200);
  expect(before).toBeGreaterThan(-400);
  const lift = await touchDrag(page, [100, 400], [300, 400], true);
  // It goes on from where it was caught, with the finger.
  const caught = await across(page, "Images");
  expect(caught).toBeGreaterThan(before + 100);
  expect(caught).toBeLessThan(before + 201);
  await lift();
  await expect(page.locator('.page-view[aria-label="Images"]')).not.toHaveAttribute("data-hidden");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page).toHaveURL(/\/images$/);
});

test("A tap on a tab slides its page in and the old one out", async ({ page }) => {
  await open(page, "/images");
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await record(page, "Chat");
  await tab(page, "Chat").tap();
  await expect(page).toHaveURL(/\/chat$/);
  await clean(page);
  const seen = await recorded(page);
  expect(seen.some((x) => x < -20 && x > -406)).toBe(true);
  expect(await across(page, "Chat")).toBe(0);
});

test.describe("On iOS", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  });

  test("Every page swiped to scrolls with the window and goes to the top by the status bar, the top bar and its tab", async ({
    page,
  }) => {
    // Held back, the event stream can't add other specs' chats to Chat's list as it scrolls.
    await page.route(/\/api\/events/, () => {});
    await open(page, "/chat");
    await tall(page);
    for (const name of ["Chat", "Images", "Videos", "Dream", "Storyboards"]) {
      // Chat's swipes are its own, and Dream's toolbar swipes as its card doesn't.
      if (name === "Images") await tab(page, name).tap();
      else if (name !== "Chat") await carried(page, 330, 60, name === "Storyboards" ? 84 : 300);
      await expect(tab(page, name)).toHaveAttribute("aria-current", "page");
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
      const list = (await page
        .getByRole("navigation", { name: "Pages", exact: true })
        .boundingBox())!;
      await page.touchscreen.tap(list.x + list.width + 8, 4);
      await expect.poll(() => scrollY(page), `${name}'s top bar`).toBe(0);
    }
  });

  test("A page swiped away from and back keeps its place", async ({ page }) => {
    // Held back, the event stream can't add other specs' storyboards or trails as they scroll.
    await page.route(/\/api\/events/, () => {});
    await open(page, "/storyboard");
    await tall(page);
    await page.waitForLoadState("networkidle");
    await expect(async () => {
      await page.evaluate(() => scrollTo(0, 300));
      await page.waitForTimeout(200);
      expect(await scrollY(page)).toBe(300);
    }).toPass();
    await right(page);
    await expect(page).toHaveURL(/\/dream$/);
    // Dream takes its own place, at its top.
    await expect.poll(() => scrollY(page)).not.toBe(300);
    await page.evaluate(() => {
      const places = new Set<number>();
      Object.assign(window, { places });
      const look = () => {
        if (document.querySelector('.page-view[aria-label="Storyboards"]:not([data-hidden])'))
          places.add(window.scrollY);
        requestAnimationFrame(look);
      };
      look();
    });
    // Dream's toolbar swipes as its card doesn't.
    await left(page, 84);
    await expect(page).toHaveURL(/\/storyboard$/);
    await expect.poll(() => scrollY(page)).toBe(300);
    // It takes the window and its place in one frame, so it never flashes at another.
    // Its first frame may be yet to come; a place noted never leaves the list.
    await expect
      .poll(() => page.evaluate(() => [...(window as never as { places: Set<number> }).places]))
      .toEqual([300]);
  });
});

test("Dream's title and bar swipe between pages, and its card is judged", async ({
  page,
  request,
}) => {
  const card = await showCard(page, request, "image", 2);
  // The deck deals its cards in any order.
  const first = (await card.textContent())!;
  const bar = page.locator("[data-page-swipe]:not(button)");
  for (const part of [card.getByRole("button", { name: "Details" }), bar]) {
    const { y, height } = (await part.boundingBox())!;
    await right(page, y + height / 2);
    await expect(page).toHaveURL(/\/videos$/);
    await clean(page);
    await left(page);
    await expect(page).toHaveURL(/\/dream$/);
    await clean(page);
    await expect(card).toHaveText(first);
  }
  const { y, height } = (await card.boundingBox())!;
  await left(page, y + height / 2);
  await expect(card).not.toHaveText(first);
  await expect(page).toHaveURL(/\/dream$/);
});
