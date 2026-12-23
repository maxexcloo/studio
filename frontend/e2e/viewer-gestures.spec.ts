import { expect, generate, isPhone, open, test, unique, upload } from "./fixtures";
import { searchFor, tile } from "./helpers";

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
  await expect(page.locator("[data-shell]")).not.toHaveAttribute("inert");
  await expect(page.locator(".pswp")).toHaveCount(0);
});

test("The app behind the viewer is inert once it has opened, until it has closed @shared", async ({
  page,
  seeded,
}) => {
  await open(page, `/images/${seeded.media[0]}`);
  const shell = page.locator("[data-shell]");
  await expect(shell).toHaveAttribute("inert");
  await page.keyboard.press("Escape");
  await expect(page.locator(".pswp")).toHaveCount(0);
  await expect(shell).not.toHaveAttribute("inert");
});
