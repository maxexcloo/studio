import { expect, generate, open, test, unique } from "./fixtures";

test("A video plays only while seen: a sheet over the viewer pauses it, and it plays on after @shared", async ({
  page,
  request,
}) => {
  const clip = { kind: "video", model: "fixture-video" };
  const { results } = await generate(request, { prompt: unique("A seen kite") }, "done", clip);
  await open(page, `/videos/${results[0]}`);
  // The neighbouring slides hold videos of their own, which wait.
  const video = page.locator(".pswp video[autoplay]");
  const paused = () => video.evaluate((v: HTMLVideoElement) => v.paused);
  await expect.poll(paused).toBe(false);
  await page.keyboard.press("Shift+Slash");
  const keys = page.getByRole("dialog", { name: "Keyboard Shortcuts", exact: true });
  await expect(keys).toBeVisible();
  await expect.poll(paused).toBe(true);
  // Started from elsewhere while covered, it stops again.
  await video.evaluate((v: HTMLVideoElement) => v.play().catch(() => {}));
  await expect.poll(paused).toBe(true);
  await page.keyboard.press("Escape");
  await expect(keys).toBeHidden();
  await expect.poll(paused).toBe(false);
});
