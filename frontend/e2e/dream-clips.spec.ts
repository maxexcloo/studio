import { expect, generate, open, test, unique } from "./fixtures";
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
  // Dream mounts ahead, hidden, once the app is idle.
  const video = page.locator("video");
  await expect(video).toHaveCount(1, { timeout: 15_000 });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as unknown as { plays: number }).plays)).toBe(0);

  const paused = () => video.evaluate((v: HTMLVideoElement) => v.paused);
  const tab = (name: string) => page.getByRole("tab", { name, exact: true }).first();
  await tab("Dream").click();
  await expect.poll(paused).toBe(false);
  await tab("Chat").click();
  await expect.poll(paused).toBe(true);
});
