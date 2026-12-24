import { expect, generate, isPhone, open, test, unique, upload } from "./fixtures";
import { closeViewer, searchFor, tile, viewerReady } from "./helpers";

test("A double tap zooms in at the point and a second one back out to fit", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(!isPhone(page) || browserName !== "chromium", "Chromium phones tap through touch");
  // Larger than the screen, so it has room to zoom.
  const id = await upload(request, `${unique("Zoomed")}.png`, [40, 90, 160], [1600, 1200]);
  await open(page, `/images/${id}`);
  const media = page.locator(".pswp__item:not([aria-hidden='true']) .pswp__img").last();
  await expect(media).toBeVisible();
  const width = async () => (await media.boundingBox())!.width;
  const fit = await width();
  const { x, y } = (await media.boundingBox())!;
  // Sent together: awaited one by one, a loaded machine's taps land too far apart to pair.
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchEnd") =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchStart" ? [{ x: x + 40, y: y + 40 }] : [],
    });
  const doubleTap = () =>
    Promise.all([touch("touchStart"), touch("touchEnd"), touch("touchStart"), touch("touchEnd")]);
  await doubleTap();
  await expect.poll(width).toBeGreaterThan(fit * 1.5);
  await doubleTap();
  await expect.poll(async () => Math.abs((await width()) - fit)).toBeLessThan(2);
});

test("Back before the viewer's code arrives returns to the gallery @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A slow glance");
  const [media] = (await generate(request, { prompt })).results;
  // Holds the viewer's code back, as a slow connection does before the idle warm-up fetches it.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let requested = () => {};
  const seen = new Promise<void>((resolve) => (requested = resolve));
  await page.route(/\/assets\/viewer-[^/]+\.js$/, async (route) => {
    requested();
    await held;
    await route.continue().catch(() => {});
  });
  try {
    await open(page, "/images");
    await searchFor(page, prompt, 1);
    await tile(page, media!).click();
    await seen;
    await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
    await page.goBack();
    await expect(page).toHaveURL(/\/images$/);
  } finally {
    release();
  }
  await page.waitForResponse(/\/assets\/viewer-[^/]+\.js$/).catch(() => {});
  await expect(tile(page, media!)).toBeVisible();
  await expect(page.locator(".pswp")).toHaveCount(0);
});

test("Leaving the viewer while it opens leaves the app usable @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A brief glance");
  const [media] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  // Other specs' results can push it below the fold, so it is found by its prompt.
  await searchFor(page, prompt, 1);
  await tile(page, media!).click();
  // The viewer's entry lands once its code has, which a cold start can still be fetching.
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.locator("[data-shell]")).not.toHaveAttribute("aria-hidden");
  await expect(page.locator(".pswp")).toHaveCount(0);
});

test("The app behind the viewer is hidden once it has opened, until it has closed @shared", async ({
  page,
  seeded,
}) => {
  await open(page, `/images/${seeded.media[0]}`);
  const shell = page.locator("[data-shell]");
  await expect(shell).toHaveAttribute("aria-hidden", "true");
  await closeViewer(page);
  await expect(shell).not.toHaveAttribute("aria-hidden");
});

test("A video's bar scrubs with the time over its thumb, and lands where it is let go", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("A clip to scrub") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  const bar = page.getByRole("slider", { name: "Position", exact: true });
  const video = page.locator(".pswp__item:not([aria-hidden='true']) video");
  const paused = () => video.evaluate((v: HTMLVideoElement) => v.paused);
  await expect.poll(paused).toBe(false);
  await expect(bar).toHaveAttribute("aria-valuemax", "1");
  const box = (await bar.boundingBox())!;
  const y = box.y + box.height - 4;
  await page.mouse.move(box.x + box.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 4 });
  // It waits while scrubbed, and says where the thumb is.
  await expect(bar.getByText("0:00 / 0:01", { exact: true })).toBeVisible();
  await expect.poll(paused).toBe(true);
  await expect(bar).toHaveAttribute("aria-valuenow", "0.5");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeCloseTo(0.5, 1);
  await page.mouse.up();
  await expect(bar.getByText("0:00 / 0:01", { exact: true })).toBeHidden();
  await expect.poll(paused).toBe(false);
  // The viewer stayed on its item: the drag was the bar's alone.
  await expect(page).toHaveURL(new RegExp(`/videos/${clip}$`));
});

test("A video skips back and forward by its buttons, and by Shift and an arrow", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("A clip to skip") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  const video = page.locator(".pswp__item:not([aria-hidden='true']) video");
  const at = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  const midway = () =>
    video.evaluate((v: HTMLVideoElement) => {
      v.pause();
      v.currentTime = 0.6;
    });
  await midway();
  await page.getByRole("button", { name: "Forward 15 Seconds", exact: true }).click();
  // Its end, which a looping clip may take for its start.
  await expect.poll(at).not.toBeCloseTo(0.6, 1);
  await midway();
  await page.getByRole("button", { name: "Back 15 Seconds", exact: true }).click();
  await expect.poll(at).toBe(0);
  await midway();
  // A phone has no keys; its double tap is checked on a clip big enough to tap, in Browse.
  if (isPhone(page)) return;
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(at).toBe(0);
  // The viewer stayed on its item.
  await expect(page).toHaveURL(new RegExp(`/videos/${clip}$`));
});
