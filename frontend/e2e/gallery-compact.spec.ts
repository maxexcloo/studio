import type { Page } from "@playwright/test";

import { expect, open, test } from "./fixtures";
import { displayButton } from "./helpers";

// Two days of one item each, newest first.
const items = [0, 1].map((i) => ({
  id: 910_000 + i,
  kind: "image",
  width: 640,
  height: 640,
  duration: 0,
  mime: "image/png",
  prompt: `Compact ${i}`,
  model: "",
  settings: {},
  title: "",
  notes: "",
  review: "pending",
  verdict: "neutral",
  origin: "composer",
  createdAt: Date.UTC(2026, 1, 20 - i, 8),
}));

/** Serves the gallery those two days, with Compact Days as given. */
async function serve(page: Page, compactDays: boolean) {
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/preferences", (route) => route.fulfill({ json: { compactDays } }));
  await page.route("**/api/gallery/timeline?*", (route) =>
    route.fulfill({
      json: items.map((m) => ({
        period: new Date(m.createdAt).toISOString().slice(0, 10),
        items: 1,
      })),
    }),
  );
  await page.route(/\/api\/media\?/, (route) =>
    new URL(route.request().url()).searchParams.has("ids")
      ? route.continue()
      : route.fulfill({ json: { items } }),
  );
}

/** Each day heading's top in the gallery. */
async function headingTops(page: Page) {
  const headings = page.getByRole("region", { name: "Images", exact: true }).getByRole("heading");
  await expect(headings).toHaveCount(2);
  return headings.evaluateAll((all) => all.map((h) => Math.round(h.getBoundingClientRect().top)));
}

test("Compact Days puts two small days on one row, each under its own heading", async ({
  page,
}) => {
  await serve(page, false);
  await open(page, "/images");
  const [first, second] = await headingTops(page);
  expect(second).toBeGreaterThan(first!);

  await page.unrouteAll();
  await serve(page, true);
  await open(page, "/images");
  const [left, right] = await headingTops(page);
  expect(right).toBe(left);
});

test("The View menu's Display rows save to the account, and Videos has them too @shared", async ({
  page,
}) => {
  // The account keeps its own for the other specs.
  let prefs = {};
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/preferences", (route) => {
    if (route.request().method() === "PATCH")
      prefs = { ...prefs, ...route.request().postDataJSON() };
    return route.fulfill({ json: prefs });
  });
  await open(page, "/videos");
  await displayButton(page, "Videos").click();
  const row = page.getByRole("menuitemcheckbox", { name: /^Compact Days/ });
  await expect(page.getByRole("menuitemcheckbox", { name: /^Captions/ })).toBeVisible();
  const saved = page.waitForRequest(
    (r) => r.method() === "PATCH" && r.url().endsWith("/api/preferences"),
  );
  await row.click();
  expect((await saved).postDataJSON()).toEqual({ compactDays: true });
  await expect(row).toBeChecked();
  await row.click();
  await expect(row).not.toBeChecked();
});
