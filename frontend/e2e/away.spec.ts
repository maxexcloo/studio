import type { Page } from "@playwright/test";

import { expect, generate, open, test, unique } from "./fixtures";
import { tile } from "./helpers";

/** Hides or shows the page as switching apps or tabs does; the event stream closes while hidden. */
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate((visible) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (visible ? "visible" : "hidden"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);

test("Returning tells of what finished while away, and Show picks it out in the gallery", async ({
  page,
  request,
}) => {
  await open(page, "/images");
  // Its tile arriving shows the stream is open and knows where to resume.
  const [first] = (await generate(request, { prompt: unique("A lit harbour") })).results;
  await expect(tile(page, first!)).toBeAttached();
  await page.getByRole("tab", { name: "Videos", exact: true }).click();
  await setVisible(page, false);
  const made = (await generate(request, { prompt: unique("A missed harbour"), count: 2 })).results;
  await setVisible(page, true);
  const notice = page.getByRole("status").filter({ hasText: /\d+ New Images?/ });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(notice).toBeHidden();
  for (const id of made) await expect(tile(page, id)).toHaveClass(/after:ring-focus/);
});
