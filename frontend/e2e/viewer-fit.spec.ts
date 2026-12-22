import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, ownAppearance, test, unique, upload } from "./fixtures";
import { action, openResults, tile, viewerReady } from "./helpers";

/** How far the shown media reaches past each edge of the space its bars and Details leave, in pixels. */
const overlap = (page: Page) =>
  page.evaluate(() => {
    const media = document
      .querySelector(".pswp__item:not([aria-hidden='true'])")!
      .querySelector(".pswp__img:not(.pswp__img--placeholder), [data-media]");
    const [header, bar] = [...document.querySelectorAll("[data-chrome]")];
    if (!media || !header || !bar) return undefined;
    const r = media.getBoundingClientRect(),
      panel = document.querySelector('aside[aria-label="Details"]');
    return {
      top: header.getBoundingClientRect().bottom - r.top,
      bottom: r.bottom - bar.getBoundingClientRect().top,
      left: -r.left,
      right: r.right - (panel?.getBoundingClientRect().left ?? innerWidth),
      ratio: r.width / r.height,
    };
  });

/** The media shows whole, at its own shape, clear of everything around it. */
async function fits(page: Page, ratio: number) {
  await expect
    .poll(async () => {
      const o = await overlap(page);
      return (
        !!o &&
        Math.max(o.top, o.bottom, o.left, o.right) <= 1 &&
        Math.abs(o.ratio / ratio - 1) < 0.02
      );
    })
    .toBe(true)
    .catch(async () => expect(await overlap(page)).toEqual(`clear on every side, ratio ${ratio}`));
}

for (const [shape, width, height] of [
  ["tall", 1000, 3000],
  ["wide", 3000, 1000],
] as const)
  test(`A ${shape} image opens whole between the bars, freshly loaded and again`, async ({
    page,
    request,
  }) => {
    // With motion, as the opening zoom is when PhotoSwipe resizes nothing.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const colour = [0, 1, 2].map(() => Math.floor(Math.random() * 256));
    const id = await upload(request, `${unique(shape)}.png`, colour, [width, height]);
    await open(page, `/images/${id}`);
    await viewerReady(page);
    await fits(page, width / height);
    await page.reload();
    await viewerReady(page);
    await fits(page, width / height);
    await action(page, "Thumbnails").click();
    await expect(page.locator("[data-chrome] [aria-current=true]")).toBeVisible();
    await fits(page, width / height);
    if (isPhone(page)) return;
    await action(page, "Details").click();
    await fits(page, width / height);
  });

test("An image opened from its tile zooms straight to its place between the bars", async ({
  page,
  request,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Short enough that the height limits it.
  if (!isPhone(page)) await page.setViewportSize({ width: 1440, height: 600 });
  const prompt = unique("A fitted pier");
  const [id] = (await generate(request, { prompt })).results;
  await openResults(page, prompt);
  // Where the zoom heads, read as PhotoSwipe sets it, and where the media rests.
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const el = target as HTMLElement;
        if (el.matches(".pswp__item:not([aria-hidden='true']) .pswp__zoom-wrap"))
          seen.push(el.style.transform);
      }
    }).observe(document.body, { attributeFilter: ["style"], subtree: true });
  });
  await tile(page, id!).click();
  await viewerReady(page);
  const { width, height } = await (await request.get(`/api/media/${id}`)).json();
  await fits(page, width / height);
  const targets = await page.evaluate(() => [
    ...new Set((window as unknown as { seen: string[] }).seen),
  ]);
  // From the tile to its place, with no second move once the bars are known.
  expect(targets.length, targets.join("\n")).toBeLessThanOrEqual(2);
});

test("A video opens whole between the bars with its controls, at larger sizes too @shared", async ({
  page,
  request,
}) => {
  // Short enough that the height limits it.
  await page.setViewportSize({ width: 1440, height: 600 });
  await ownAppearance(page, { size: "large", density: "comfortable" });
  const clip = { kind: "video", model: "fixture-video" };
  const { results } = await generate(request, { prompt: unique("A fitted clip") }, "done", clip);
  const { width, height } = await (await request.get(`/api/media/${results[0]}`)).json();
  await open(page, `/videos/${results[0]}`);
  await viewerReady(page);
  await expect(page.getByRole("slider", { name: "Position" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-size", "large");
  await fits(page, width / height);
});

/** The shown media's size and the room its bars and Details leave it, in CSS pixels. */
const sizes = (page: Page) =>
  page.evaluate(() => {
    const media = document
      .querySelector(".pswp__item:not([aria-hidden='true'])")
      ?.querySelector(".pswp__img:not(.pswp__img--placeholder)");
    const [header, bar] = [...document.querySelectorAll("[data-chrome]")];
    if (!media || !header || !bar) return undefined;
    const r = media.getBoundingClientRect(),
      panel = document.querySelector('aside[aria-label="Details"]');
    return {
      width: Math.round(r.width),
      height: Math.round(r.height),
      room: {
        width: Math.round(panel?.getBoundingClientRect().left ?? innerWidth),
        height: Math.round(bar.getBoundingClientRect().top - header.getBoundingClientRect().bottom),
      },
    };
  });

test("A small image shows at its own size and a large one fits the stage @shared", async ({
  page,
  request,
}) => {
  const colour = [0, 1, 2].map(() => Math.floor(Math.random() * 256));
  const small = await upload(request, `${unique("small")}.png`, colour, [120, 90]);
  await open(page, `/images/${small}`);
  await viewerReady(page);
  await expect.poll(() => sizes(page).then((s) => s && [s.width, s.height])).toEqual([120, 90]);

  const large = await upload(request, `${unique("large")}.png`, colour, [4000, 3000]);
  await open(page, `/images/${large}`);
  await viewerReady(page);
  // Whole, and as large as the stage allows on one side.
  await expect
    .poll(async () => {
      const s = await sizes(page);
      if (!s) return false;
      const fit = Math.min(s.room.width / 4000, s.room.height / 3000);
      return Math.abs(s.width - 4000 * fit) <= 1 && Math.abs(s.height - 3000 * fit) <= 1;
    })
    .toBe(true)
    .catch(async () => expect(await sizes(page)).toEqual("fitted to the stage"));
});
