import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { closeFilters, openFilters, searchGallery, shown } from "./helpers";

test.beforeEach(async ({ page }) => {
  test.skip(!isPhone(page), "Bottom sheets are a phone layout");
  await open(page, "/images");
});

test("A phone sheet closes on a tap outside it", async ({ page }) => {
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const queue = page.getByRole("dialog", { name: /^Activity/ });
  await expect(queue).toBeVisible();
  await page.touchscreen.tap(195, 40);
  await expect(queue).toBeHidden();
});

test("A sheet opens and closes over the gallery where it was scrolled", async ({
  page,
  request,
}) => {
  // Its own results, searched: another spec's result arriving above moves a scrolled gallery
  // to keep its place.
  const prompt = unique("A scrolled sheet");
  for (let i = 0; i < 3; i++) await generate(request, { prompt, count: 4 });
  const searched = page.waitForResponse((r) => new URL(r.url()).searchParams.get("q") === prompt);
  const search = await searchGallery(page, prompt);
  await searched;
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  // The Search key gives the toolbar back with the query kept.
  await search.press("Enter");
  // Short enough that the gallery scrolls; selecting keeps the toolbar, and so Filters, in view.
  await page.setViewportSize({ width: 390, height: 320 });
  await page.getByRole("button", { name: "Select", exact: true }).click();
  // The gallery scrolls with the window.
  const scrollY = () => page.evaluate(() => window.scrollY);
  const at = await page.evaluate(() => (window.scrollTo(0, 10_000), window.scrollY));
  expect(at).toBeGreaterThan(0);
  const filters = await openFilters(page);
  expect(await scrollY()).toBe(at);
  await closeFilters(filters);
  expect(await scrollY()).toBe(at);
});

// Desktop alone: phones show it as a bottom sheet.
test("A dialog taller than the window scrolls to its last control @shared", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 560 });
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New Project", exact: true });
  await form.getByRole("button", { name: "More Options", exact: true }).click();
  const last = form.getByText("Higher Priority", { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
});

test.describe("With motion", () => {
  test.use({ reducedMotion: "no-preference" });

  test("A closed sheet still slides out when the frame after the close comes late", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Activity", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: /^Activity/ });
    const close = sheet.getByRole("button", { name: "Close", exact: true });
    await close.scrollIntoViewIfNeeded();
    // Where the sheet sits in each frame until it has gone, with the first frame after the close
    // drawn late, as WebKit draws a session's first close. The slide is slowed to outlast a loaded
    // machine's own late frames, and the late frame outlasts the slide.
    const tops = sheet.evaluate(
      (panel) =>
        new Promise<number[]>((done) => {
          const tops = [panel.getBoundingClientRect().top];
          const play = Element.prototype.animate;
          Element.prototype.animate = function (keyframes, options) {
            return play.call(this, keyframes, { ...(options as object), duration: 1000 });
          };
          const stall = () => {
            const end = performance.now() + 1300;
            while (performance.now() < end);
          };
          addEventListener("click", () => requestAnimationFrame(stall), {
            capture: true,
            once: true,
          });
          const frame = () => {
            if (!panel.isConnected || tops.length > 200) return done(tops);
            tops.push(panel.getBoundingClientRect().top);
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }),
    );
    await close.tap();
    const [rest, ...frames] = await tops;
    const bottom = page.viewportSize()!.height;
    // Past where the first frame left it, rather than gone.
    expect(frames.filter((top) => top > rest + 1 && top < bottom - 1).length).toBeGreaterThan(1);
  });
});
