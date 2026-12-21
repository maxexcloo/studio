import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { tile } from "./helpers";

/** Settings' layer, named on phones by the section its title picks. */
const settings = (page: Page) =>
  page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Close", exact: true }) });

const closes = {
  Close: (page: Page) => settings(page).getByRole("button", { name: "Close", exact: true }).click(),
  Escape: (page: Page) => page.keyboard.press("Escape"),
};

async function openFromImages(page: Page, id: number) {
  await open(page, "/images");
  await expect(tile(page, id)).toBeVisible();
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(settings(page)).toBeVisible();
}

async function backOnImages(page: Page, id: number) {
  await expect(settings(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
  await expect(tile(page, id)).toBeVisible();
}

// Closing fades Settings out first, so these run with motion on.
test.use({ reducedMotion: "no-preference" });

for (const [how, close] of Object.entries(closes)) {
  test(`Settings opened by its address shows Images after ${how}`, async ({ page, request }) => {
    test.skip(how === "Escape" && isPhone(page), "Phones have no Escape key");
    const [id] = (await generate(request, { prompt: unique("A harbour under Settings") })).results;
    await open(page, "/settings/appearance");
    await expect(settings(page)).toBeVisible();
    await close(page);
    await backOnImages(page, id!);
  });
}

for (const [how, close] of Object.entries({ ...closes, Back: (page: Page) => page.goBack() })) {
  test(`Settings returns to the page it opened over after ${how}`, async ({ page, request }) => {
    test.skip(how === "Escape" && isPhone(page), "Phones have no Escape key");
    const [id] = (await generate(request, { prompt: unique("A jetty under Settings") })).results;
    await openFromImages(page, id!);
    await close(page);
    await backOnImages(page, id!);
  });
}

test("Settings closes to the page beneath after switching sections on a phone", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Desktop lists the sections beside them");
  const [id] = (await generate(request, { prompt: unique("A pier under Settings") })).results;
  await openFromImages(page, id!);
  await settings(page).getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Appearance", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Dark", exact: true })).toBeAttached();
  await expect(page.getByRole("menu")).toBeHidden();
  await closes.Close(page);
  await backOnImages(page, id!);
});

test("Settings stays shown when its close steps back onto another of its sections", async ({
  page,
  request,
}) => {
  const [id] = (await generate(request, { prompt: unique("A quay under Settings") })).results;
  await openFromImages(page, id!);
  // A link pushes the section rather than replacing it, so Close steps back onto the first.
  await page.evaluate(() => {
    const link = Object.assign(document.createElement("a"), { href: "/settings/appearance" });
    document.querySelector(".layer-content")!.append(link);
    link.click();
  });
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await closes.Close(page);
  await expect(page).toHaveURL(/\/settings$/);
  await expect(settings(page)).toHaveCSS("opacity", "1");
  await expect(settings(page).getByRole("button", { name: "Close", exact: true })).toBeEnabled();
  await closes.Close(page);
  await backOnImages(page, id!);
});
