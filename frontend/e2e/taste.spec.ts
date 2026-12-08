import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

// Settings › Taste is one page, and Dream's own settings open from Dream.

const dreamMenu = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};

test("Settings › Taste shows what was learnt, then Your Rules, then where taste applies @shared", async ({
  page,
}) => {
  await page.goto("/settings#taste");
  const taste = page.getByRole("region", { name: "Settings: Taste", exact: true });
  await expect(taste.getByText("Summary", { exact: true })).toBeVisible();
  await expect(taste.getByRole("button", { name: "Refresh Learnt Taste" })).toBeVisible();
  await expect(taste.getByRole("heading", { level: 4 })).toHaveText([
    "Your Rules",
    "Use My Taste In",
    "Danger Zone",
  ]);
});

test("Dream › Dream Settings… saves as it changes and Taste opens Settings › Taste", async ({
  page,
}) => {
  await page.goto("/dream");
  await dreamMenu(page, "Dream Settings…");
  const sheet = page.getByRole("dialog", { name: "Dream Settings", exact: true });
  const unseen = sheet.getByRole("textbox", { name: "Pause After Unseen", exact: true });
  await expect(unseen).not.toHaveValue("");
  const before = Number(await unseen.inputValue());
  const next = String(before === 1 ? 2 : before - 1);
  // Other specs share this Studio's Dream, so the save is answered here and changes nothing.
  const saved: unknown[] = [];
  await page.route("**/api/plugins/dream/settings", (route) => {
    saved.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await unseen.fill(next);
  await unseen.press("Enter");
  await expect.poll(() => saved).toEqual([{ pauseAfterUnseen: Number(next) }]);
  await sheet
    .getByRole("radiogroup", { name: "Upscale Kept Results" })
    .getByText("4×", { exact: true })
    .click();
  await expect
    .poll(() => saved)
    .toEqual([{ pauseAfterUnseen: Number(next) }, { upscaleKept: "4x" }]);
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await expect(sheet).toBeHidden();
  await dreamMenu(page, "Taste");
  await expect(page.getByRole("region", { name: "Settings: Taste", exact: true })).toBeVisible();
});
