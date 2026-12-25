import type { Page } from "@playwright/test";

import { expect, generate, open, test, unique } from "./fixtures";
import { chooseView, tab, tile } from "./helpers";

/** Hides or shows the page as switching apps or tabs does; the event stream closes while hidden. */
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate((visible) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (visible ? "visible" : "hidden"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);

test("Returning tells of what finished while away, and a press picks it out in the gallery", async ({
  page,
  request,
}) => {
  // A picture finished before the stream opens is in neither the first read nor the stream.
  const stream = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/events");
  await open(page, "/images");
  await stream;
  // Its tile arriving shows the stream knows where to resume.
  const [first] = (await generate(request, { prompt: unique("A lit harbour") })).results;
  await expect(tile(page, first!)).toBeAttached();
  const notice = page.getByRole("button", { name: /\d+ New Images?/ });
  // Another page says nothing of new images.
  await tab(page, "Videos").click();
  await setVisible(page, false);
  await generate(request, { prompt: unique("A harbour missed elsewhere") });
  const back = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/events");
  await setVisible(page, true);
  await back;
  await expect(notice).toBeHidden();
  // Another gallery view (Review) also says nothing of new images.
  await tab(page, "Images").click();
  await chooseView(page, "Review");
  await setVisible(page, false);
  await generate(request, { prompt: unique("A harbour missed in review") });
  const backReview = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/events");
  await setVisible(page, true);
  await backReview;
  await expect(notice).toBeHidden();
  await chooseView(page, "All");
  await setVisible(page, false);
  const made = (await generate(request, { prompt: unique("A missed harbour"), count: 2 })).results;
  await setVisible(page, true);
  // One pill over the page, never in the header.
  await expect(notice).toBeVisible();
  await expect(page.locator("header").filter({ has: notice })).toHaveCount(0);
  await notice.click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(notice).toBeHidden();
  for (const id of made) await expect(tile(page, id)).toHaveClass(/after:ring-focus/);
});
