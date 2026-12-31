import { expect, isPhone, open, test, unique } from "./fixtures";
import { closeFilters, pick, pickFilter, tab } from "./helpers";
import {
  backToTrails,
  freshTrail,
  openFromList,
  pictures,
  row,
  send,
  trailList,
} from "./helpers-iterate";

test("The Iterate list sorts by name and filters, and Use Default restores them @shared", async ({
  page,
}) => {
  const tag = unique("Sorted").replace(/\W/g, "");
  for (const name of [`${tag} Apple`, `${tag} Banana`]) {
    await freshTrail(page);
    await send(page, name);
    await expect(pictures(page, name)).toHaveCount(1, { timeout: 15_000 });
  }
  if (isPhone(page)) await backToTrails(page);
  const list = trailList(page);
  await list.getByRole("textbox", { name: "Search Iterate", exact: true }).fill(tag);
  const rows = list.locator("[data-trail]").filter({ hasText: tag });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(`${tag} Banana`);
  await list.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Name A–Z");
  await expect(rows.first()).toContainText(`${tag} Apple`);
  // Pin one session so Pinned exists as a filter, while Videos stays absent with no video trails.
  await rows
    .filter({ hasText: `${tag} Banana` })
    .getByRole("button", { name: "More" })
    .click();
  await pick(page, "Pin");
  const filters = list.getByRole("button", { name: "Filters", exact: true });
  await filters.click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await pickFilter(panel, "Pinned", "Pinned");
  await closeFilters(panel);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(`${tag} Banana`);
  await filters.click();
  await panel.getByRole("button", { name: "Use Default", exact: true }).click();
  await closeFilters(panel);
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(`${tag} Banana`);
  // Unpin so the sort check below orders solely by name/recency.
  await rows
    .filter({ hasText: `${tag} Banana` })
    .getByRole("button", { name: "More" })
    .click();
  await pick(page, "Unpin");
  await expect(rows.first()).toContainText(`${tag} Apple`);
  await list.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Recently Active");
  await expect(rows.first()).toContainText(`${tag} Banana`);
});

test("An open session is pinned and unpinned from its own menu", async ({ page }) => {
  const name = unique("Brass Lantern");
  await freshTrail(page);
  await send(page, name);
  await expect(pictures(page, name)).toHaveCount(1, { timeout: 15_000 });
  // The session's own More, in its header above its step's, which shows first.
  const both = page.getByRole("button", { name: "More", exact: true });
  await expect(both).toHaveCount(2);
  const more = both.first();
  await more.click();
  await pick(page, "Pin");
  await more.click();
  await pick(page, "Unpin");
  await more.click();
  await pick(page, "Pin");
  if (isPhone(page)) await backToTrails(page);
  const pinned = trailList(page).getByRole("region", { name: "Pinned", exact: true });
  await expect(row(page, name)).toBeVisible();
  await expect(pinned.locator("[data-trail]").filter({ hasText: name })).toHaveCount(1);
  // Unpinned again, so the other specs' lists stay as they expect.
  await row(page, name).getByRole("button", { name: "More" }).click();
  await pick(page, "Unpin");
  await expect(pinned.locator("[data-trail]").filter({ hasText: name })).toHaveCount(0);
});

test("A new session opens on the list, and the trail opened then stays open", async ({
  browser,
  page,
}) => {
  await freshTrail(page);
  const name = unique("Paper Lantern");
  await send(page, name);
  const other = await browser.newContext({
    baseURL: process.env.STUDIO_URL,
    viewport: page.viewportSize(),
  });
  const second = await other.newPage();
  await open(second, "/iterate");
  await expect(trailList(second)).toBeVisible();
  const step = second.getByRole("region", { name, exact: true });
  await expect(step).toBeHidden();
  await openFromList(second, name);
  await expect(step).toBeVisible();
  await tab(second, "Images").click();
  await tab(second, "Iterate").click();
  await expect(step).toBeVisible();
  await second.reload();
  await expect(step).toBeVisible();
  await other.close();
});

test("Each trail has an address, which a reload and a link open and Back steps through", async ({
  page,
  context,
}) => {
  const names = [unique("Cedar Box"), unique("Copper Bell")];
  const steps = names.map((name) => page.getByRole("region", { name, exact: true }));
  for (const name of names) {
    await freshTrail(page);
    await send(page, name);
    await expect(pictures(page, name)).toHaveCount(1, { timeout: 15_000 });
  }
  const second = page.url();
  expect(second).toMatch(/\/iterate\/[\da-f-]{36}$/);
  await page.reload();
  await expect(steps[1]!).toBeVisible();
  if (isPhone(page)) await backToTrails(page);
  await openFromList(page, names[0]!);
  await expect(steps[0]!).toBeVisible();
  const first = page.url();
  expect(first).not.toBe(second);
  await page.goBack();
  if (isPhone(page)) {
    // The phone's list lies between them.
    await expect(page).toHaveURL(/\/iterate$/);
    await expect(trailList(page)).toBeVisible();
    await page.goForward();
  } else {
    await expect(steps[1]!).toBeVisible();
    await expect(page).toHaveURL(second);
    await page.goForward();
  }
  await expect(steps[0]!).toBeVisible();
  // The link's own trail opens, whichever this tab had open.
  const other = await context.newPage();
  await open(other, new URL(second).pathname);
  await expect(other.getByRole("region", { name: names[1]!, exact: true })).toBeVisible();
  // An address naming no trail is Iterate's own.
  await open(other, "/iterate/nonsense");
  await expect(other).toHaveURL(isPhone(page) ? /\/iterate$/ : /\/iterate\/[\da-f-]{36}$/);
});

test("Iterate's list keeps its toolbar while its trails load @shared", async ({ page }) => {
  await page.route(/\/api\/sets\?/, () => {});
  await open(page, "/iterate");
  const list = trailList(page);
  await expect(list.getByText("Loading Iterate")).toBeVisible();
  await expect(list.getByRole("textbox", { name: "Search Iterate", exact: true })).toBeVisible();
});
