import { type Locator } from "@playwright/test";

import { expect, test, unique } from "./fixtures";

/**
 * Checks a list shows three rows and Show More, expands in place and collapses again from the
 * keyboard, keeping focus on the control; returns how many rows Show More counted.
 */
async function showsThreeThenMore(list: Locator) {
  const rows = list.getByRole("table").locator("tbody tr");
  await expect(rows).toHaveCount(3);
  const more = list.getByRole("button", { name: /^Show More \(\d+\)$/ });
  const hidden = Number((await more.textContent())!.match(/\d+/)![0]);
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.press("Enter");
  await expect(rows).toHaveCount(3 + hidden);
  const less = list.getByRole("button", { name: "Show Less", exact: true });
  await expect(less).toHaveAttribute("aria-expanded", "true");
  await expect(less).toBeFocused();
  await less.press("Enter");
  await expect(rows).toHaveCount(3);
  await expect(more).toBeFocused();
  return hidden;
}

test("Settings › Account shows three sessions, then the rest with Show More", async ({
  page,
  playwright,
  baseURL,
}) => {
  // Single-user Studio signs in each new browser, so fresh API contexts add sessions.
  for (let index = 0; index < 4; index++) {
    const api = await playwright.request.newContext({ baseURL });
    await api.get("/api/me");
    await api.dispose();
  }
  await page.goto("/settings#account");
  const sessions = page.getByRole("region", { name: "Sessions", exact: true });
  expect(await showsThreeThenMore(sessions)).toBeGreaterThanOrEqual(1);
});

test("A guide's four versions show three with Show More (1) @shared", async ({ page }) => {
  const id = unique("show-more").replace(" ", "-");
  const name = unique("Tidal guide");
  for (let version = 0; version < 4; version++) {
    const saved = await page.request.put(`/api/plugins/library/items/guides/${id}`, {
      data: { name, version, data: { instruction: `Favour tide ${version + 1}.` } },
    });
    expect(saved.ok()).toBe(true);
  }
  await page.goto("/library#guides");
  await page.getByRole("textbox", { name: "Search Guides", exact: true }).fill(name);
  await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Versions…", exact: true }).click();
  const versions = page.getByRole("dialog", { name: `${name} Versions` });
  await expect(versions.getByRole("button", { name: "Show More (1)", exact: true })).toBeVisible();
  expect(await showsThreeThenMore(versions)).toBe(1);
  await expect(versions.getByRole("row", { name: "Version 4", exact: true })).toContainText(
    "Current",
  );
});
