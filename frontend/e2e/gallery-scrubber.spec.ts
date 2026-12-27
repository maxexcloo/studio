import type { Locator, Page } from "@playwright/test";

import { expect, isPhone, open, test } from "./fixtures";
import { shown } from "./helpers";

// Forty days of fifteen items, newest first, each day between 11:00 and 19:00 in Sydney.
const DAYS = 40;
const items = Array.from({ length: DAYS * 15 }, (_, i) => {
  const at = Date.UTC(2026, 1, 20 - Math.floor(i / 15), 8) - (i % 15) * 1_800_000;
  return {
    id: 900_000 + i,
    kind: "image",
    width: [512, 768, 640][i % 3],
    height: [768, 512, 640][i % 3],
    duration: 0,
    mime: "image/png",
    prompt: `Scrubbed ${i}`,
    model: "",
    settings: {},
    title: "",
    notes: "",
    review: "pending",
    verdict: "neutral",
    origin: "composer",
    createdAt: at,
  };
});
const period = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Serves the gallery's list and timeline from `items`, a page of 45 at a time. */
async function serve(page: Page) {
  // Held back, the event stream can't add other specs' new results above these days.
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/gallery/timeline?*", (route) => {
    const days = Array.from({ length: DAYS }, (_, d) => ({
      period: period(items[d * 15]!.createdAt),
      items: 15,
    }));
    const oldest = new URL(route.request().url()).searchParams.get("sort") === "oldest";
    return route.fulfill({ json: oldest ? days.reverse() : days });
  });
  await page.route(/\/api\/media\?/, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("ids")) return route.continue();
    const p = url.searchParams;
    const oldest = p.get("sort") === "oldest";
    const list = (oldest ? [...items].reverse() : items).filter(
      (m) =>
        (!p.has("until") || m.createdAt < Number(p.get("until"))) &&
        (!p.has("from") || m.createdAt >= Number(p.get("from"))),
    );
    const start = Number(p.get("cursor") ?? 0);
    const next = start + 45;
    return route.fulfill({
      json: {
        items: list.slice(start, next),
        ...(next < list.length ? { nextCursor: String(next) } : {}),
      },
    });
  });
}

/** Waits for a day's heading to land at the top, clear of the toolbar. */
async function landsAtTop(gallery: Locator, heading: Locator) {
  const top = (await gallery.getByRole("button", { name: "Sort", exact: true }).boundingBox())!;
  await expect(async () => {
    const y = (await heading.boundingBox({ timeout: 1000 }))!.y;
    expect(y).toBeGreaterThan(top.y + top.height);
    expect(y).toBeLessThan(top.y + 120);
  }).toPass({ timeout: 5000 });
}

test("Dragging the date scrubber lands on the day under the thumb and scrolls on from there @shared", async ({
  page,
}) => {
  await serve(page);
  await open(page, "/images");
  const gallery = page.getByRole("region", { name: "Images", exact: true });
  const scrubber = page.getByRole("slider", { name: "Date", exact: true });
  const thumb = scrubber.locator("div");
  const track = (await scrubber.boundingBox())!;
  const x = track.x + track.width / 2;
  const target = track.y + track.height * 0.75;

  // A quick drag reaches days not loaded yet, so the list restarts there with newer items above.
  await page.mouse.move(x, track.y + 4);
  await page.mouse.down();
  await page.mouse.move(x, track.y + 20, { steps: 2 });
  await page.mouse.move(x, target, { steps: 3 });
  await page.mouse.up();

  // Scrubbing is pure scrolling: no filter chip, no Back button, and All stays All.
  await expect(page.getByRole("button", { name: /^Remove From / })).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: /^All\b/ })).toBeVisible();
  await expect(gallery.getByRole("button", { name: /^Found\b/ })).toHaveCount(0);

  // The day it shows lands at the top, clear of the toolbar, once its list arrives, and the thumb
  // stays by the pointer rather than going back to the top.
  const day = (await scrubber.getAttribute("aria-valuetext"))!;
  const heading = gallery.getByRole("heading", { name: new RegExp(`\\b${day}\\b`) });
  await landsAtTop(gallery, heading);
  expect(Math.abs((await thumb.boundingBox())!.y - target)).toBeLessThan(80);

  // The wheel over the scrubber scrolls smoothly in both directions as newer days page in above.
  const landed = (await heading.boundingBox())!.y;
  await page.mouse.move(x, track.y + track.height / 2);
  await page.mouse.wheel(0, -600);
  await expect.poll(async () => (await heading.boundingBox())!.y).toBeGreaterThan(landed + 300);
  const up = (await heading.boundingBox())!.y;
  await page.mouse.wheel(0, 600);
  await expect.poll(async () => (await heading.boundingBox())!.y).toBeLessThan(up - 300);
});

test("Clicking the date scrubber's track lands on the day there @shared", async ({ page }) => {
  await serve(page);
  await open(page, "/images");
  const gallery = page.getByRole("region", { name: "Images", exact: true });
  const scrubber = page.getByRole("slider", { name: "Date", exact: true });
  const track = (await scrubber.boundingBox())!;
  await page.mouse.click(track.x + track.width / 2, track.y + track.height * 0.6125);

  await expect(page.getByRole("button", { name: /^Remove From / })).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: /^All\b/ })).toBeVisible();
  await expect(gallery.getByRole("button", { name: /^Found\b/ })).toHaveCount(0);

  // The middle of day 24 of 40 is under the pointer; it lands at the top, clear of the toolbar.
  const day = (await scrubber.getAttribute("aria-valuetext"))!;
  expect(day).toBe(
    new Date(items[24 * 15]!.createdAt).toLocaleDateString("en-AU", {
      day: "numeric",
      month: "short",
      timeZone: "Australia/Sydney",
    }),
  );
  const heading = gallery.getByRole("heading", { name: new RegExp(`\\b${day}\\b`) });
  await landsAtTop(gallery, heading);

  // Clicking the top of the track returns to the first day.
  await page.mouse.click(track.x + track.width / 2, track.y + 2);
  const firstDay = new Date(items[0]!.createdAt).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    timeZone: "Australia/Sydney",
  });
  const firstHeading = gallery.getByRole("heading", { name: new RegExp(`\\b${firstDay}\\b`) });
  await landsAtTop(gallery, firstHeading);
});

test("Clicking the top of the date scrubber calls off a jump still loading @shared", async ({
  page,
}) => {
  await serve(page);
  // The items newer than the day jumped to arrive only once the jump is called off.
  let arrive!: () => void, arrived!: () => void;
  const held = new Promise<void>((resolve) => (arrive = resolve));
  const done = new Promise<void>((resolve) => (arrived = resolve));
  await page.route(/\/api\/media\?(.*&)?from=/, async (route) => {
    await held;
    await route.fulfill({ json: { items: items.slice(0, 45) } });
    arrived();
  });
  await open(page, "/images");
  const gallery = page.getByRole("region", { name: "Images", exact: true });
  const scrubber = page.getByRole("slider", { name: "Date", exact: true });
  const track = (await scrubber.boundingBox())!;
  const x = track.x + track.width / 2;
  const waiting = page.waitForRequest(/\/api\/media\?(.*&)?from=/);
  await page.mouse.click(x, track.y + track.height * 0.6125);
  await waiting;
  await page.mouse.click(x, track.y + 2);
  arrive();
  await done;
  // A jump still on its way would land within the frames after its items arrive.
  await page.evaluate(async () => {
    for (let i = 0; i < 30; i++) await new Promise(requestAnimationFrame);
  });
  await landsAtTop(gallery, gallery.getByRole("heading", { name: /\b20 Feb\b/ }));
});

test("Clicking the date scrubber's track lands on the day there with the oldest first @shared", async ({
  page,
}) => {
  await serve(page);
  await open(page, "/images");
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Oldest First", exact: true }).click();
  const gallery = page.getByRole("region", { name: "Images", exact: true });
  const sydney = (t: number) =>
    new Date(t).toLocaleDateString("en-AU", {
      day: "numeric",
      month: "short",
      timeZone: "Australia/Sydney",
    });
  await expect(gallery.getByRole("heading").first()).toContainText(sydney(items.at(-1)!.createdAt));
  const scrubber = page.getByRole("slider", { name: "Date", exact: true });
  const track = (await scrubber.boundingBox())!;
  await page.mouse.click(track.x + track.width / 2, track.y + track.height * 0.6125);

  await expect(page.getByRole("button", { name: /^Remove From / })).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: /^All\b/ })).toBeVisible();
  await expect(gallery.getByRole("button", { name: /^Found\b/ })).toHaveCount(0);

  // The track keeps the newest day at its top, so the same day is under the pointer; it lands at
  // the top of the list, with the older days paging in above it.
  const day = (await scrubber.getAttribute("aria-valuetext"))!;
  expect(day).toBe(sydney(items[24 * 15]!.createdAt));
  const heading = gallery.getByRole("heading", { name: new RegExp(`\\b${day}\\b`) });
  await landsAtTop(gallery, heading);
});

test("End scrolls the gallery before anything in it is clicked @shared", async ({ page }) => {
  await serve(page);
  await open(page, "/images");
  const gallery = page.getByRole("region", { name: "Images", exact: true });
  const first = gallery.getByRole("heading").first();
  await expect(first).toBeInViewport();
  await page.keyboard.press("End");
  await expect(first).not.toBeInViewport();
});

test("On a phone only the scrubber's thumb takes a finger, not the tiles under its track", async ({
  page,
}) => {
  test.skip(!isPhone(page), "A desktop's track takes clicks");
  await serve(page);
  await open(page, "/images");
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  const scrubber = page.getByRole("slider", { name: "Date", exact: true });
  const track = (await scrubber.boundingBox())!;
  const thumb = (await scrubber.locator("div").boundingBox())!;
  const under = (y: number) =>
    page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest("[role=slider]"),
      [track.x + 4, y],
    );
  expect(await under(thumb.y + thumb.height / 2)).toBe(true);
  expect(await under(track.y + track.height / 2)).toBe(false);
});
