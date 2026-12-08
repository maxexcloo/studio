import type { Page } from "@playwright/test";

import { expect, isPhone, test, unique } from "./fixtures";

type Edit = { likes?: { text: string }; never?: string[]; areas?: string[] };

// Settings › Taste is one page, and Dream's own settings open from Dream.

const dreamMenu = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};

test("Settings › Taste saves Likes as typed, Never Include and where taste applies, and opens what was learnt", async ({
  page,
}) => {
  // Other specs share this account's taste, so saves are answered here and change nothing.
  const saved: Edit[] = [];
  await page.route("**/api/plugins/taste/profile", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const edit = route.request().postDataJSON() as Edit;
    saved.push(edit);
    const current = (await (await page.request.get("/api/plugins/taste/profile")).json()) as {
      preferences: object;
    };
    return route.fulfill({
      json: { ...current, preferences: { ...current.preferences, ...edit } },
    });
  });
  await page.goto("/settings#taste");
  const taste = page.getByRole("region", { name: "Settings: Taste", exact: true });
  const text = unique("Quiet harbours at dawn");
  const likes = taste.getByRole("textbox", { name: "Likes", exact: true });
  if (isPhone(page)) {
    await likes.click();
    const editor = page.getByRole("dialog", { name: "Likes", exact: true });
    await editor.getByRole("textbox", { name: "Likes", exact: true }).fill(text);
    await editor.getByRole("button", { name: "Done", exact: true }).click();
  } else {
    await likes.fill(text);
  }
  await expect.poll(() => saved.findLast((edit) => edit.likes)?.likes?.text).toBe(text);

  const never = taste.getByRole("combobox", { name: "Never Include", exact: true });
  await never.fill("laundry rooms");
  await never.press("Enter");
  await expect.poll(() => saved.findLast((edit) => edit.never)?.never).toContain("laundry rooms");

  const chats = taste
    .getByRole("group", { name: "Use My Taste In", exact: true })
    .getByRole("checkbox", { name: "Chats", exact: true });
  const was = await chats.isChecked();
  await chats.click();
  await expect
    .poll(() => saved.findLast((edit) => edit.areas)?.areas?.includes("chats"))
    .toBe(!was);

  await taste.getByRole("button", { name: /Learnt From Your Ratings/ }).click();
  const learnt = page.getByRole("dialog", { name: "Learnt From Your Ratings", exact: true });
  await expect(learnt.getByText("Summary", { exact: true })).toBeVisible();
  await learnt.getByRole("button", { name: "Done", exact: true }).click();
  await expect(learnt).toBeHidden();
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
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await expect(sheet).toBeHidden();
  await dreamMenu(page, "Taste");
  await expect(page.getByRole("region", { name: "Settings: Taste", exact: true })).toBeVisible();
});
