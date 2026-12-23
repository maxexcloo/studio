import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { openFilters } from "./helpers";
import { browser, civitaiPictures, openSource, showTab } from "./helpers-browse";

/** Civitai's pictures as pages of two hundred, where only those `prompted` names carry a prompt; `last` ends them. */
async function pages(page: Page, prompted: (at: number) => number, last = Infinity) {
  const read: number[] = [];
  await page.route("**/api/plugins/civitai/media?*", async (route) => {
    const at = Number(new URL(route.request().url()).searchParams.get("cursor") ?? 1);
    read.push(at);
    const res = await route.fetch({
      url: route
        .request()
        .url()
        .replace(/&?cursor=\d+/, ""),
    });
    const json = await res.json();
    const { generation, ...first } = json.items[0];
    json.items = Array.from({ length: 200 }, (_, i) => ({
      ...first,
      id: at * 1000 + i,
      ...(i < prompted(at) && { generation }),
    }));
    json.hasNext = at < last;
    json.nextCursor = at < last ? String(at + 1) : "";
    await route.fulfill({ response: res, json });
  });
  return read;
}

async function hasPrompt(page: Page) {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await expect(browser(page).locator("[data-tile]").first()).toBeVisible();
  const panel = await openFilters(page);
  await panel.getByText("Has Prompt", { exact: true }).click();
  await page.keyboard.press("Escape");
}

test("A Civitai filter that leaves little keeps reading until it has a screenful", async ({
  page,
}) => {
  // Nothing with a prompt until the fifth page.
  const read = await pages(page, (at) => (at === 5 ? 12 : 0));
  await hasPrompt(page);
  await expect(browser(page).locator("[data-tile='media:5000']")).toBeVisible();
  expect(read).toEqual(expect.arrayContaining([1, 2, 3, 4, 5]));
  await expect(browser(page).getByText("No Matches", { exact: true })).toHaveCount(0);
});

test("A search that finds nothing stops at 2,000 read, in one block with Search More, until Civitai's end", async ({
  page,
}) => {
  const read = await pages(page, () => 0, 12);
  await hasPrompt(page);
  const more = browser(page).getByRole("button", { name: "Search More", exact: true });
  await expect(more).toBeVisible();
  const none = browser(page).getByText("No Matches", { exact: true });
  const count = browser(page).getByRole("status").filter({ hasText: "read so far" });
  await expect(count).toHaveText("0 of the 2,000 images read so far");
  expect(Math.max(...read)).toBe(10);
  // Centred together: the words, the count under them, then the button.
  const [a, b, c] = await Promise.all([none, count, more].map((l) => l.boundingBox()));
  const middle = (box: typeof a) => box!.x + box!.width / 2;
  expect(Math.abs(middle(a) - middle(b))).toBeLessThan(2);
  expect(Math.abs(middle(b) - middle(c))).toBeLessThan(2);
  expect(a!.y).toBeLessThan(b!.y);
  expect(b!.y).toBeLessThan(c!.y);
  await more.click();
  await expect(count).toHaveText("0 of the 2,400 images read so far");
  await expect(none).toBeVisible();
  await expect(more).toHaveCount(0);
  expect(Math.max(...read)).toBe(12);
});

test("With a few found, Search More says how far it has read", async ({ page }) => {
  await pages(page, (at) => (at === 1 ? 3 : 0));
  await hasPrompt(page);
  await expect(browser(page).locator("[data-tile]").first()).toBeVisible();
  const more = browser(page).getByRole("button", { name: "Search More", exact: true });
  // It reads on as the end of the listing nears.
  await expect(async () => {
    await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>("[data-browse-scroller]");
      if (pane && getComputedStyle(pane).overflowY !== "visible")
        pane.scrollTop = pane.scrollHeight;
      else scrollTo(0, document.documentElement.scrollHeight);
    });
    await expect(more).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(browser(page).getByText("Searched 2,000", { exact: true })).toBeVisible();
});
