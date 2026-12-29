import { expect, generate, open, test, unique } from "./fixtures";
import { tab } from "./helpers";
import { routeCards } from "./helpers-dream";

test("Dream's clips play only while Dream shows", async ({ page, request }) => {
  const clip = { kind: "video", model: "fixture-video" };
  const { results } = await generate(request, { prompt: unique("A drifting kite") }, "done", clip);
  await routeCards(page, request, results[0]!, "video", "A waiting clip");
  // Counts each clip that starts, however briefly.
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    Object.assign(window, { plays: 0 });
    HTMLMediaElement.prototype.play = function () {
      (window as unknown as { plays: number }).plays++;
      return play.call(this);
    };
  });
  await open(page, "/chat");
  // Dream stays idle while hidden: it neither fetches nor plays its clip until shown.
  const video = page.locator("video");
  await page.waitForTimeout(500);
  await expect(video).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { plays: number }).plays)).toBe(0);

  const paused = () => video.evaluate((v: HTMLVideoElement) => v.paused);
  await tab(page, "Dream").click();
  await expect(video).toHaveCount(1, { timeout: 15_000 });
  await expect.poll(paused).toBe(false);
  // The card's own controls, along its foot, pause it and play it on.
  const card = page.locator("[class*='touch-none']");
  await card.getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(paused).toBe(true);
  await card.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(paused).toBe(false);
  await tab(page, "Chat").click();
  await expect(video).toHaveCount(0);
});

test("A clip paused before it can play stays paused once it can", async ({ page, request }) => {
  const clip = { kind: "video", model: "fixture-video" };
  const { results } = await generate(request, { prompt: unique("A slow kite") }, "done", clip);
  await routeCards(page, request, results[0]!, "video", "A slow clip");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**/api/media/${results[0]}/file*`, async (route) => {
    await held;
    await route.continue();
  });
  await open(page, "/dream");
  const video = page.locator("[class*='touch-none'] video");
  const state = () =>
    video.evaluate((v: HTMLVideoElement) => ({ paused: v.paused, ready: v.readyState >= 3 }));
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  release();
  await expect.poll(state).toEqual({ paused: true, ready: true });
  // Long enough for a start made as it became ready.
  await page.waitForTimeout(300);
  expect(await state()).toEqual({ paused: true, ready: true });
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => (await state()).paused).toBe(false);
});

test("No clip loads or starts while a card moves", async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const clip = { kind: "video", model: "fixture-video" };
  const { results } = await generate(request, { prompt: unique("A dragged kite") }, "done", clip);
  await routeCards(page, request, results[0]!, "video", "A moving clip", 4);
  await page.route("**/api/plugins/dream/cards/*/verdict", (route) => route.fulfill({ json: {} }));
  await page.addInitScript(() => {
    const counts = { made: 0, plays: 0 };
    Object.assign(window, { counts });
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = function () {
      counts.plays++;
      return play.call(this);
    };
    const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src")!;
    Object.defineProperty(HTMLMediaElement.prototype, "src", {
      ...src,
      set(url) {
        counts.made++;
        src.set!.call(this, url);
      },
    });
  });
  await open(page, "/dream");
  const counts = () =>
    page.evaluate(() => ({ ...(window as unknown as { counts: object }).counts }));
  // The top card's clip plays and the next one's waits.
  await expect.poll(counts).toEqual({ made: 2, plays: 1 });
  const front = page.locator("[class*='touch-none'] > :not([inert])").first();
  const box = (await front.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const press = async (dx: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 4 });
  };
  await press(-200);
  await page.mouse.up();
  // The next card is grabbed as the judged one leaves, and held until long after it has gone.
  await press(40);
  const grabbed = await counts();
  await page.waitForTimeout(800);
  expect(await counts()).toEqual(grabbed);
  await page.mouse.up();
  await expect.poll(counts).toEqual({ made: 3, plays: 2 });
});

test("The clips coming up load ahead and play from their copy", async ({ page, request }) => {
  const clip = { kind: "video", model: "fixture-video" };
  const ids = (
    await Promise.all(
      Array.from({ length: 4 }, () =>
        generate(request, { prompt: unique("An early kite") }, "done", clip),
      ),
    )
  ).map((r) => r.results[0]!);
  await routeCards(page, request, ids, "video", "An early clip");
  await page.route("**/api/plugins/dream/cards/*/verdict", (route) => route.fulfill({ json: {} }));
  // The top clip and the next load themselves; the one after is read ahead of its card.
  const ahead = page.waitForEvent(
    "requestfinished",
    (r) => r.resourceType() === "fetch" && /\/api\/media\/\d+\/file\?size=display$/.test(r.url()),
  );
  await open(page, "/dream");
  await ahead;
  const videos = page.locator("[class*='touch-none'] video");
  await expect(videos).toHaveCount(2);
  await page.keyboard.press("a");
  await expect(page.locator("video[src^='blob:']")).toHaveCount(1);
});
