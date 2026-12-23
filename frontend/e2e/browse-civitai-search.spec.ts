import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { openFilters } from "./helpers";
import { browser, civitaiPictures, openSource, showTab } from "./helpers-browse";

/** Civitai's pictures as pages of twenty, where only those `prompted` names carry a prompt; `last` ends them. */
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
    json.items = Array.from({ length: 20 }, (_, i) => ({
      ...first,
      id: at * 100 + i,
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
  await expect(browser(page).locator("[data-tile='media:500']")).toBeVisible();
  expect(read).toEqual(expect.arrayContaining([1, 2, 3, 4, 5]));
  await expect(browser(page).getByText("No Matches", { exact: true })).toHaveCount(0);
});

test("It stops after ten pages with Search More, and says No Matches only at Civitai's end", async ({
  page,
}) => {
  const read = await pages(page, () => 0, 12);
  await hasPrompt(page);
  const more = browser(page).getByRole("button", { name: "Search More", exact: true });
  await expect(more).toBeVisible();
  await expect(browser(page).getByText("No Matches Yet", { exact: true })).toBeVisible();
  expect(Math.max(...read)).toBe(10);
  await more.click();
  await expect(browser(page).getByText("No Matches", { exact: true })).toBeVisible();
  await expect(more).toHaveCount(0);
  expect(Math.max(...read)).toBe(12);
});
