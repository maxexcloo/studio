import type { Locator, Page } from "@playwright/test";

import { expect, isPhone, open, test } from "./fixtures";
import { openActivity, tile } from "./helpers";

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
  await queue.getByRole("button", { name: "More", exact: true }).first().click();
  await opensPlain(page, page.getByRole("menu", { name: "More", exact: true }));
});

test("Activity opens from a key on its first control, ringed @shared", async ({ page }) => {
  await open(page, "/images");
  await page.getByRole("button", { name: "Activity", exact: true }).press("Enter");
  const queue = page.getByRole("dialog", { name: /^Activity/ });
  await expect(queue.getByRole("button", { name: "More", exact: true }).first()).toBeFocused();
  expect(await ringed(page)).toEqual(["More"]);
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
  await expect(picker.getByRole("button", { name: "1 Image", exact: true })).toBeFocused();
  expect(await ringed(page)).toEqual(["1 Image"]);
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

test("A dialog with a text field opens ready to type in it @shared", async ({ page, seeded }) => {
  await open(page, "/images");
  const item = tile(page, seeded.media[0]!);
  await item.hover();
  await item.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Title & Notes…", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toBeFocused();
});
