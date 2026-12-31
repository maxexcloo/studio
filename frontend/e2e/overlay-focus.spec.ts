import type { Locator, Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { openActivity, openResults, tile } from "./helpers";
import { chatWithReply, headerMore, openChat } from "./helpers-chat";

/** What is ringed or, in a menu, shaded: the first control of a list a pointer opened never is. */
const ringed = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(":focus-visible")]
      .filter((el) => !el.matches("input, textarea"))
      // Tailwind's ring is a shadow without blur, 2px wide, or 4px beyond its 2px offset.
      .filter((el) =>
        / 0px 0px 0px [24]px/.test(
          getComputedStyle(el).boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px \d+px/g, ""),
        ),
      )
      .map((el) => el.getAttribute("aria-label") ?? el.textContent),
  );

/** Focus is inside, so the overlay has settled, on nothing a pointer didn't choose. */
async function opensPlain(page: Page, overlay: Locator) {
  await expect(overlay).toBeVisible();
  await expect.poll(() => overlay.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  expect(await ringed(page)).toEqual([]);
}

test("Activity opens from a press with nothing ringed", async ({ page }) => {
  const queue = await openActivity(page);
  await opensPlain(page, queue);
  await expect(queue).toBeFocused();
  await queue.getByRole("button", { name: /^GPU Use/ }).click();
  await opensPlain(page, page.getByRole("menu"));
});

test("Activity opens from a key on its first control, ringed @shared", async ({ page }) => {
  await open(page, "/images");
  const activity = page.getByRole("button", { name: "Activity", exact: true });
  const queue = page.getByRole("dialog", { name: /^Activity/ });
  const pause = queue.getByRole("button", { name: "Pause Dream", exact: true });
  // Its first opening loads its parts, so the popup itself takes focus until they show.
  await activity.press("Enter");
  await expect(pause).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(queue).toBeHidden();
  await expect(activity).toBeFocused();
  await activity.press("Enter");
  await expect(pause).toBeFocused();
  expect(await ringed(page)).toEqual(["Pause Dream"]);
});

test("A composer chip's choices open plain from a press and ringed from a key", async ({
  page,
}) => {
  await open(page, "/create");
  const chip = page.getByRole("button", { name: "1 Image", exact: true });
  const picker = page.getByRole("dialog", { name: "Count", exact: true });
  await chip.click();
  await opensPlain(page, picker);
  if (isPhone(page)) return;
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await chip.press("Enter");
  await expect(picker.getByRole("button", { name: "1", exact: true })).toBeFocused();
  expect(await ringed(page)).toEqual(["1"]);
});

test("A dialog opened from a menu by keyboard gives focus back to the menu's button @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Keyed", "Renamed soon.");
  await openChat(page, chat);
  await headerMore(page, chat.title).press("Enter");
  const row = page.getByRole("menuitem", { name: "Rename…", exact: true });
  await row.press("Enter");
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  const renamed = unique("Renamed by Key");
  await title.fill(renamed);
  await title.press("Enter");
  await expect(title).toBeHidden();
  await expect(headerMore(page, renamed)).toBeFocused();
});

test("A confirmation and a select open plain from a press", async ({ page }) => {
  await open(page, "/settings");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Reset All Settings", exact: true });
  await opensPlain(page, confirm);
  await expect(confirm).toBeFocused();
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toBeHidden();
  await page.getByRole("button", { name: /^Enhance Prompts/ }).click();
  await opensPlain(page, page.getByRole("listbox"));
});

test("A dialog with a text field opens ready to type in it @shared", async ({ page, request }) => {
  const prompt = unique("A lamp on a sill");
  const [id] = (await generate(request, { prompt })).results;
  await openResults(page, prompt);
  const item = tile(page, id!);
  await item.hover();
  await item.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Title & Notes…", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toBeFocused();
});
