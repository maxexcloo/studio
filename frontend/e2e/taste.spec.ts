import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

// Settings › Taste is one page, and Dream's own settings open from Dream.

const dreamMenu = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};

test("Settings › Taste shows what was learnt, then Your Rules, then where taste applies", async ({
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
  const before = await unseen.inputValue();
  const next = String(Number(before) === 1 ? 2 : Number(before) - 1);
  // Other specs share this Studio's Dream, so the value goes back as it was.
  for (const value of [next, before]) {
    const saved = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/plugins/dream/settings") && request.method() === "PUT",
    );
    await unseen.fill(value);
    await unseen.press("Enter");
    expect((await saved).postDataJSON()).toEqual({ pauseAfterUnseen: Number(value) });
  }
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await expect(sheet).toBeHidden();
  await dreamMenu(page, "Taste");
  await expect(page.getByRole("region", { name: "Settings: Taste", exact: true })).toBeVisible();
});
