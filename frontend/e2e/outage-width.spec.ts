import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

const desktop = { width: 1440, height: 1000 };
const phone = { width: 390, height: 844 };

/** Has the models answer as Studio does while Radiance is out of reach, until `back` is called; `asked` settles at the first. */
async function radianceDown(page: Page, path: string) {
  let down = true;
  const asked = Promise.withResolvers<void>();
  await page.route(path, async (route) => {
    if (!down) return route.continue();
    await route.fulfill({ status: 424, json: { error: "Radiance isn't answering" } });
    asked.resolve();
  });
  return { asked: asked.promise, back: () => (down = false) };
}

for (const [from, to, change] of [
  [phone, desktop, "from phone to desktop width"],
  [desktop, phone, "from desktop to phone width"],
] as const) {
  test(`Images recovers from an outage after a change ${change} @shared`, async ({ page }) => {
    await page.setViewportSize(from);
    const radiance = await radianceDown(page, "**/api/models");
    await page.goto("/images");
    await radiance.asked;
    await page.setViewportSize(to);
    // The composer's controls show once the models are known; with no prompt, its button says this.
    const composer = page.getByRole("button", { name: "Open the Composer", exact: true });
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toBeVisible();
    await expect(composer).toBeHidden();
    radiance.back();
    await expect(composer.first()).toBeVisible({ timeout: 20_000 });
  });

  test(`Chat recovers from an outage after a change ${change} @shared`, async ({ page }) => {
    await page.setViewportSize(from);
    const radiance = await radianceDown(page, "**/api/assistant/models");
    await page.goto("/chat/new");
    const notice = page.getByRole("alert").filter({ hasText: "Chat models are unavailable." });
    await expect(notice.first()).toBeVisible();
    await page.setViewportSize(to);
    await expect(notice.first()).toBeVisible();
    radiance.back();
    await expect(page.getByRole("button", { name: "Fixture Chat", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(notice).toHaveCount(0);
  });
}
