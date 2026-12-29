import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique, viewer } from "./fixtures";
import { closeViewer, openResults, shown, tab, tile, viewerReady } from "./helpers";
import { browser, civitaiPictures, pickFromMark } from "./helpers-browse";

/** Administration's layer, named on phones by the section its title picks. */
const settings = (page: Page) =>
  page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Close", exact: true }) });

/** Every way to leave the gallery and come back to it. */
const AWAY: Record<
  string,
  {
    leave: (page: Page) => unknown;
    back: (page: Page) => unknown;
    /** Its page is hidden meanwhile, so it reads what arrived only once it shows again. */
    hidden?: boolean;
  }
> = {
  "another tab": {
    leave: (page) => tab(page, "Chat").click(),
    back: (page) => tab(page, "Images").click(),
    hidden: true,
  },
  Back: {
    leave: (page) => tab(page, "Chat").click(),
    back: (page) => page.goBack(),
    hidden: true,
  },
  Settings: {
    leave: async (page) => {
      await page.evaluate(() => {
        history.pushState(null, "", "/administration/plugins");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await expect(settings(page)).toBeVisible();
    },
    back: (page) => settings(page).getByRole("button", { name: "Close", exact: true }).click(),
  },
  Browse: {
    leave: async (page) => {
      await page.getByRole("button", { name: "Studio", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Civitai", exact: true }).click();
      await expect(browser(page)).toBeVisible();
    },
    back: (page) => pickFromMark(page, "Studio"),
  },
  "the viewer": {
    leave: async (page) => {
      await inView(page).click();
      await viewerReady(page);
    },
    back: async (page) => {
      await closeViewer(page);
      await expect(viewer(page)).toBeHidden();
    },
  },
};

/** The tile looked at, marked by `hold`. */
const inView = (page: Page) => page.locator("a[data-looked-at]");

/** Scrolls the gallery to `top` and notes the first tile whole in view clear of the bars and its place. */
async function hold(page: Page, top: number) {
  const pane = page.getByRole("region", { name: "Images", exact: true }).locator(".pane").first();
  const phone = isPhone(page);
  const offset = () => pane.evaluate((e, own) => (own ? e.scrollTop : scrollY), !phone);
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  await expect(async () => {
    await pane.evaluate(
      (e, [own, top]) => (own ? e : document.scrollingElement!).scrollTo({ top: top as number }),
      [!phone, top] as const,
    );
    await page.waitForTimeout(100);
    expect(await offset()).toBe(top);
  }).toPass();
  const id = await page.locator(`a[data-id]${shown}`).evaluateAll((all) => {
    const tile = all.find((el) => {
      const box = el.getBoundingClientRect();
      return box.top > 130 && box.bottom < innerHeight - 150;
    })!;
    tile.setAttribute("data-looked-at", "");
    return Number(tile.getAttribute("data-id"));
  });
  const place = () => tile(page, id).evaluate((el) => Math.round(el.getBoundingClientRect().top));
  return { offset, place };
}

for (const [name, { leave, back, hidden }] of Object.entries(AWAY))
  // 40 px is just off the top, where the first tile is still in view.
  for (const top of name === "another tab" ? [40, 600] : [600])
    test(`Results arriving while away in ${name} leave the tile looked at in its place, ${top} px down`, async ({
      page,
      request,
    }) => {
      test.slow();
      const prompt = unique("A place kept");
      await Promise.all([
        generate(request, { prompt: `${prompt} 0`, count: 16 }),
        generate(request, { prompt: `${prompt} 1`, count: 16 }),
      ]);
      await civitaiPictures(page);
      // Searched, so other specs' results don't come too.
      await openResults(page, prompt, 32);
      const { offset, place } = await hold(page, top);
      const [before, was] = [await place(), await offset()];
      await leave(page);
      const counted = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/media" && r.ok(),
      );
      await generate(request, { prompt: `${prompt} later`, count: 12 });
      if (!hidden) await counted;
      await back(page);
      await counted;
      await expect.poll(place).toBe(before);
      await expect.poll(offset).toBeGreaterThan(was);
      // Nor does it move once the return has settled.
      await page.waitForTimeout(500);
      expect(await place()).toBe(before);
    });

test("Results arriving while away show at once in a gallery left at its top", async ({
  page,
  request,
}) => {
  const prompt = unique("A top kept");
  await generate(request, { prompt, count: 16 });
  await openResults(page, prompt, 16);
  const { offset } = await hold(page, 0);
  await tab(page, "Chat").click();
  const [arrived] = (await generate(request, { prompt: `${prompt} later`, count: 4 })).results;
  await tab(page, "Images").click();
  await expect(tile(page, arrived!)).toBeInViewport();
  expect(await offset()).toBe(0);
});

for (const [name, made, later] of [
  ["", 96, 0],
  // Whole rows on every screen, enough to put the tile past all that had loaded.
  [" after many more arrive", 96, 80],
] as const)
  test(`A reload${name} comes back to the tile looked at, past the first page, and a new visit starts at the top`, async ({
    page,
    request,
  }) => {
    // In a collection of its own, so other specs' results don't come too.
    const { id } = (await (
      await request.post("/api/gallery/collections", { data: { name: unique("Places") } })
    ).json()) as { id: string };
    const add = async (count: number) => {
      const { results } = await generate(request, { prompt: unique("A place left"), count });
      await request.post(`/api/gallery/collections/${id}/media`, { data: { ids: results } });
    };
    await add(made);
    // Short pages, so the place lies several in; a reload reads them once what comes later is in.
    let arrived: Promise<void> | undefined;
    await page.route(/\/api\/media\?/, async (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set("limit", "12");
      await arrived;
      return route.continue({ url: url.href });
    });
    await open(page, `/images?view=collection:${id}`);
    const { offset, place } = await hold(page, 1500);
    const before = await place();
    // The page being left hears of nothing that comes later.
    await page.route(/\/api\/events/, () => {});
    const reloaded = page.reload();
    if (later) arrived = add(later);
    await reloaded;
    await expect.poll(async () => Math.abs((await place()) - before)).toBeLessThan(3);
    // Nor does it move once the page has settled.
    await page.waitForTimeout(500);
    expect(Math.abs((await place()) - before)).toBeLessThan(3);

    await open(page, "/images");
    await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
    await page.waitForTimeout(500);
    expect(await offset()).toBe(0);
  });
