import { expect, generate, open, test, unique } from "./fixtures";
import { searchMedia, shown } from "./helpers";

test("A searched gallery keeps its place when it refreshes while the next page loads @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A paged shoreline");
  await generate(request, { prompt, count: 100 });
  await generate(request, { prompt, count: 30 });
  const searched = (url: URL) =>
    url.pathname === "/api/media" && url.searchParams.get("q") === prompt;
  // The refresh of the first page waits here, as a slow search does, while the next page lands.
  let hold = false;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let refreshes = 0;
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (hold && searched(url) && !url.searchParams.has("cursor")) {
      refreshes++;
      await held;
    }
    // Two pages in all, the first well past the view: a deeper list waits to be shown again before it
    // refreshes.
    if (searched(url)) url.searchParams.set("limit", "100");
    await route.continue({ url: url.href });
  });
  await open(page, "/images");
  await searchMedia(page, prompt);
  const tiles = page.locator(`a[data-id]${shown}`);
  await expect(tiles.first()).toBeVisible();
  // The pane stays while the tiles in it come and go.
  const pane = page.locator(".pane").filter({ has: tiles }).last();
  const scroll = (to?: "end") =>
    pane.evaluate((pane, to) => {
      const scroller =
        getComputedStyle(pane).overflowY === "visible" ? document.scrollingElement! : pane;
      if (to) scroller.scrollTop = scroller.scrollHeight;
      return { height: scroller.scrollHeight, top: scroller.scrollTop };
    }, to);
  const first = (await scroll()).height;

  // Any other item arriving makes a searched list read again, since only the server can match it.
  hold = true;
  await generate(request, { prompt: unique("Something else") });
  await expect.poll(() => refreshes).toBe(1);
  const next = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return searched(url) && url.searchParams.has("cursor");
  });
  await scroll("end");
  await next;
  await expect.poll(async () => (await scroll()).height).toBeGreaterThan(first);
  const { top } = await scroll("end");
  expect(top).toBeGreaterThan(first);

  release();
  // It reads again with both pages rather than putting back the one it asked for.
  await expect.poll(() => refreshes).toBeGreaterThan(1);
  expect((await scroll()).top).toBe(top);
});
