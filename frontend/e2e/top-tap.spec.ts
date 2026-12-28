import type { Page } from "@playwright/test";

import { chatRuns, expect, generate, isPhone, open, test, unique } from "./fixtures";
import { openResults, shown, tab } from "./helpers";
import { log } from "./helpers-chat";

/** Scrolls the tallest scroller in view, the document included, down a little and returns a reader of its offset. */
async function scrollDown(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const el = [...document.querySelectorAll<HTMLElement>("*")]
          .filter(
            (e) =>
              e.scrollHeight > e.clientHeight + 40 &&
              (e === document.scrollingElement ||
                (e.offsetParent &&
                  !e.closest("[inert], .page-view[data-hidden]") &&
                  /auto|scroll/.test(getComputedStyle(e).overflowY))),
          )
          .sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
        if (!el) return false;
        el.scrollTop = 40;
        Object.assign(window, { scrolled: el });
        // A view still opening puts its kept place back a frame later, so the scroll is made again.
        await new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame)));
        return el.scrollTop > 0;
      }),
    )
    .toBe(true);
  const offset = () =>
    page.evaluate(() => (window as never as { scrolled: Element }).scrolled.scrollTop);
  await expect.poll(offset).toBeGreaterThan(0);
  return offset;
}

// A short window, so every page here is long enough to scroll at any Size.
test.beforeEach(({ page }) =>
  page.setViewportSize({ width: page.viewportSize()!.width, height: 600 }),
);

test("A tap on the top bar's empty space scrolls a layer to the top", async ({ page }) => {
  test.skip(!isPhone(page), "The bar's tap is for phones");
  await open(page, "/administration/plugins");
  await expect(page.getByRole("dialog", { name: "Plugins" })).toBeVisible();
  const offset = await scrollDown(page);
  // Right of the title, which picks the section.
  await page.touchscreen.tap(290, 28);
  await expect.poll(offset).toBe(0);
});

test("A tap in the gap beside Activity doesn't open it", async ({ page }) => {
  test.skip(!isPhone(page), "The bar's tap is for phones");
  await open(page, "/images");
  // Between the tabs and Activity, where touch adjustment would send the tap's click to the button.
  const activity = page.getByRole("button", { name: "Activity", exact: true });
  const box = (await activity.boundingBox())!;
  await page.touchscreen.tap(box.x - 1, box.y + box.height / 2);
  // Long enough for the click a tap brings.
  await page.waitForTimeout(400);
  await expect(activity).toHaveAttribute("aria-expanded", "false");
});

test("A tap on the active tab returns to the default subpage, then scrolls to the top", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "The tab's tap is for phones");
  const id = await chatRuns(
    request,
    unique("Scrolled chat"),
    ["One", "Two", "Three", "Four"].map(unique),
  );
  await open(page, `/chat/${id}`);
  await scrollDown(page);
  await tab(page, "Chat").tap();
  await expect(page).toHaveURL(/\/chat$/);
  const search = page.getByRole("textbox", { name: "Search Chats", exact: true });
  await expect(search).toBeInViewport();
  // Chat comes back as it was left, at its list.
  await tab(page, "Images").click();
  await expect(page).toHaveURL(/\/images$/);
  await tab(page, "Chat").click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(search).toBeInViewport();
});

test("Coming back to a page by its tab keeps its place", async ({ page, request }) => {
  test.skip(isPhone(page), "A phone's Chat tab opens the list");
  const id = await chatRuns(
    request,
    unique("Kept chat"),
    ["One", "Two", "Three", "Four"].map(unique),
  );
  await open(page, `/chat/${id}`);
  const pane = page.locator(".pane").filter({ has: log(page) });
  const offset = () => pane.evaluate((e) => e.scrollTop);
  await expect.poll(offset).toBeGreaterThan(100);
  await pane.evaluate((e) => (e.scrollTop = 100));
  // Earlier messages mount above, which moves the offset but not the view.
  let before = NaN;
  await expect.poll(async () => before === (before = await offset())).toBe(true);
  await tab(page, "Images").click();
  await expect(page).toHaveURL(/\/images$/);
  await tab(page, "Chat").click();
  await expect(page).toHaveURL(new RegExp(id));
  // Any scroll to the top is a smooth one.
  await page.waitForTimeout(500);
  expect(await offset()).toBe(before);
  await tab(page, "Chat").click();
  await expect.poll(offset).toBe(0);
});

test("A header page that scrolls with the window holds it only while it shows, beneath any layer", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Pages scroll with the window on phones");
  const html = page.locator("html");
  const bar = page.getByRole("banner");
  await open(page, "/dream");
  await expect(html).toHaveAttribute("data-scroll", "page");
  await expect(bar).toBeInViewport();
  // The top bar stays at the top, the page in the flow beneath it.
  await expect.poll(async () => (await bar.boundingBox())?.y).toBe(0);
  await tab(page, "Chat").click();
  await expect(page.getByRole("textbox", { name: "Search Chats", exact: true })).toBeInViewport();
  await expect(page.getByRole("region", { name: "Dream" })).toBeHidden();
  await tab(page, "Dream").click();
  await expect(html).toHaveAttribute("data-scroll", "page");
  await page.evaluate(() => {
    history.pushState(null, "", "/administration/plugins");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(html).toHaveAttribute("data-scroll", "layer");
  const settings = page.getByRole("dialog", { name: "Plugins" });
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(html).toHaveAttribute("data-scroll", "page");
  await expect(page.getByRole("region", { name: "Dream" })).toBeInViewport();
});

test("The gallery scrolls with the window on a phone, keeps its place and goes to the top on a tap of its tab", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Pages scroll with the window on phones");
  // Enough of its own results for the gallery to outgrow the screen, searched so no others come.
  const prompt = unique("A tall stack");
  for (let i = 0; i < 6; i++) await generate(request, { prompt: `${prompt} ${i}`, count: 4 });
  const html = page.locator("html");
  await openResults(page, prompt, 24);
  await expect(html).toHaveAttribute("data-scroll", "page");
  const offset = await scrollDown(page);
  expect(
    await page.evaluate(
      () => (window as never as { scrolled: Element }).scrolled === document.scrollingElement,
    ),
  ).toBe(true);
  // Stuck, the bar overlaps the window's top edge by a pixel, so no sliver of the page shows above it.
  expect((await page.getByRole("banner").boundingBox())!.y).toBe(-1);
  // Results arriving meanwhile are `gallery-held-place.spec.ts`'s.
  const held = page.locator(`a[data-id]${shown}`).first();
  const id = await held.getAttribute("data-id");
  const top = () =>
    page.locator(`a[data-id="${id}"]${shown}`).evaluate((el) => el.getBoundingClientRect().top);
  const place = await top();
  await tab(page, "Chat").click();
  await expect(page.getByRole("textbox", { name: "Search Chats", exact: true })).toBeInViewport();
  await tab(page, "Images").click();
  await expect.poll(top).toBe(place);
  expect(await offset()).toBeGreaterThan(0);
  await tab(page, "Images").tap();
  await expect.poll(offset).toBe(0);
});

test.describe("On iOS", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  });
  test("Settings scrolls with the window, so iOS's status-bar tap takes it to the top", async ({
    page,
  }) => {
    test.skip(!isPhone(page), "The status bar is a phone's");
    await open(page, "/administration/plugins");
    const settings = page.getByRole("dialog", { name: "Plugins" });
    await expect(page.locator("html")).toHaveAttribute("data-scroll", "layer");
    const first = settings.locator("section").first();
    const top = async () => (await first.boundingBox())!.y;
    // The sheet slides in, so its resting place is read once two reads agree.
    let before = NaN;
    await expect.poll(async () => before === (before = await top())).toBe(true);
    await page.evaluate(() => scrollTo(0, 400));
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100);
    // The content moves with the window while the header stays.
    await expect.poll(top).toBeLessThan(before - 100);
    await expect(settings.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
    // The status-bar tap scrolls the document to its top.
    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(top).toBe(before);
    // Closed, the gallery beneath takes the window back.
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-scroll", "page");
  });
  test("A chat scrolls its anchored pane, and iOS's status-bar tap takes it to the top", async ({
    page,
    request,
  }) => {
    test.skip(!isPhone(page), "The status bar is a phone's");
    const id = await chatRuns(
      request,
      unique("Status tap chat"),
      ["One", "Two", "Three", "Four"].map(unique),
    );
    await open(page, `/chat/${id}`);
    const paneTop = () =>
      page.evaluate(
        () => document.querySelector<HTMLElement>(".pane[data-anchored]")?.scrollTop ?? 0,
      );
    // It opens at its newest message, then the status-bar tap scrolls the anchored pane to its top.
    await expect.poll(paneTop).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(1);
    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(paneTop).toBe(0);
  });
  test("A short chat goes to its top while its messages change, by a tap or a drag", async ({
    page,
    request,
  }) => {
    test.skip(!isPhone(page), "The status bar is a phone's");
    const id = await chatRuns(request, unique("Short tap chat"), [unique("One")]);
    // Short enough to scroll less than its own height, but not to fit.
    await page.setViewportSize({ width: 390, height: 440 });
    await open(page, `/chat/${id}`);
    const rest = () =>
      page.evaluate(
        () => document.querySelector<HTMLElement>(".pane[data-anchored]")?.scrollTop ?? 0,
      );
    await expect.poll(rest).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(1);
    for (const by of ["tap", "drag"]) {
      const top = await page.evaluate(async (by) => {
        const pane = document.querySelector<HTMLElement>(".pane[data-anchored]")!;
        const frames = async (n: number) => {
          for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
        };
        pane.scrollTop = pane.scrollHeight;
        await frames(3);
        if (by === "drag") {
          pane.scrollTop -= 20;
          await frames(3);
        }
        // A message changes as the scroll lands, as when a reply streams in.
        const changed = pane
          .querySelector("[data-message]")!
          .appendChild(document.createElement("i"));
        changed.remove();
        if (by === "tap") scrollTo(0, 0);
        else pane.scrollTop = 0;
        await frames(10);
        return pane.scrollTop;
      }, by);
      expect(top, by).toBe(0);
    }
  });
});
