import { expect, isPhone, test } from "./fixtures";
import { openFilters } from "./helpers";
import {
  browser,
  civitaiPictures,
  civitaiViewer,
  modelDetails,
  openSource,
  showTab,
} from "./helpers-browse";
import { civitaiMedia } from "./upstream";

test("Civitai's videos show their length and filter by it", async ({ page }) => {
  await civitaiPictures(page);
  // WebKit stalls on a routed video, so the clips fail to load.
  await page.route(`${civitaiMedia}/*.mp4`, (route) => route.abort());
  // Four videos: 5 s, 20 s, 45 s and one Civitai gives no length for.
  await page.route("**/api/plugins/civitai/media?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const first = json.items?.[0];
    if (first?.kind === "video")
      json.items = [5, 20, 45, undefined].map((duration, i) => ({
        ...first,
        id: 500 + i,
        duration,
      }));
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Videos");
  const tiles = browser(page).locator("[data-tile]");
  await expect(browser(page).locator("[data-tile='media:501']")).toContainText("0:20");

  const panel = await openFilters(page);
  await panel.getByText("Under 10 s", { exact: true }).click();
  // Escape closes Filters and keeps what was chosen.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(tiles).toHaveCount(1);
  await expect(browser(page).locator("[data-tile='media:500']")).toContainText("0:05");
  // Its Details name the length too.
  await tiles.getByRole("link").first().click();
  const details = await modelDetails(page);
  await expect(details.getByText("Length", { exact: true })).toBeVisible();
  await expect(details.getByText("0:05", { exact: true })).toBeVisible();
  // A phone's Details are a sheet over the viewer.
  if (isPhone(page)) await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(civitaiViewer(page)).toHaveCount(0);

  // Pictures have no lengths to filter by.
  await showTab(page, "Images");
  await expect((await openFilters(page)).getByText("Under 10 s", { exact: true })).toHaveCount(0);
});
