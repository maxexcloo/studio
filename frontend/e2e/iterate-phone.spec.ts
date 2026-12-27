import { expect, isPhone, test, unique } from "./fixtures";
import { tab } from "./helpers";
import {
  backToTrails,
  freshTrail,
  openFromList,
  pictures,
  prompt,
  send,
  trailList,
} from "./helpers-iterate";

test("On a phone the composer grows upwards from its place, and sits above the keyboard", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Desktops keep the whole composer open");
  await page.setViewportSize({ width: 390, height: 800 });
  await freshTrail(page);
  const composer = page.getByRole("form", { name: "Composer", exact: true });
  const edges = async () => {
    const box = (await composer.boundingBox())!;
    return { top: Math.round(box.y), bottom: Math.round(box.y + box.height) };
  };
  await expect(prompt(page)).toBeVisible();
  const before = await edges();
  await prompt(page).fill("One\nTwo\nThree\nFour");
  await expect.poll(async () => (await edges()).top).toBeLessThan(before.top);
  expect((await edges()).bottom).toBe(before.bottom);
  // As the keyboard opens.
  await page.setViewportSize({ width: 390, height: 500 });
  await expect.poll(async () => (await edges()).bottom).toBe(before.bottom - 300);
});

test("On a phone the list scrolls with the window and the open trail above its composer, each to its own place", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Pages scroll with the window on phones");
  await freshTrail(page);
  const first = unique("Long Fence");
  await send(page, first);
  // Another spec's slow job may hold the one image lane first.
  await expect(pictures(page, first).first()).toBeVisible({ timeout: 15_000 });
  // Reloaded with the event stream held back, so other specs' trails can't arrive in the list,
  // whose rows the browser's scroll anchoring keeps in view by moving the window.
  await page.route(/\/api\/events/, () => {});
  await page.reload();
  await backToTrails(page);
  await openFromList(page, first);
  await expect(pictures(page, first).first()).toBeVisible();
  // Taller than the screen whatever either holds.
  await page.addStyleTag({
    content:
      "html[data-scroll] .page-stack, .page-view[aria-label=Iterate] .pane[data-anchored] > div { min-height: 3000px !important }",
  });
  const frames = () =>
    page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const scrollY = () => page.evaluate(() => window.scrollY);
  // A view's place is restored a frame after it shows; a scroll the frame after counts as its own.
  const down = async (to: number) => {
    await frames();
    await page.evaluate((y) => scrollTo(0, y), to);
    await expect.poll(scrollY).toBe(to);
    await frames();
  };
  const iterate = tab(page, "Iterate");
  const pane = page.locator('.page-view[aria-label="Iterate"] .pane[data-anchored]');
  const paneTop = () => pane.evaluate((e) => e.scrollTop);
  await expect(page.locator("html")).not.toHaveAttribute("data-scroll");
  await expect.poll(paneTop).toBeGreaterThan(300);
  await pane.evaluate((e) => (e.scrollTop = 300));
  await frames();
  await iterate.tap();
  await expect(trailList(page)).toBeVisible();
  await expect.poll(scrollY).toBe(0);
  await down(200);
  await page.evaluate(() => history.back());
  await expect(trailList(page)).toBeHidden();
  await expect.poll(paneTop).toBe(300);
  await iterate.tap();
  await expect(trailList(page)).toBeVisible();
  await expect.poll(scrollY).toBe(200);
  await iterate.tap();
  await expect.poll(scrollY).toBe(0);
  await down(200);
  // Another page and back keeps the list where it was.
  await tab(page, "Images").tap();
  await expect(page).toHaveURL(/\/images$/);
  await iterate.tap();
  await expect(trailList(page)).toBeVisible();
  await expect.poll(scrollY).toBe(200);
  // The status-bar tap.
  await expect(page.locator("html")).toHaveAttribute("data-scroll", "page");
  await down(0);
});
