import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import {
  action,
  openResults,
  selectionBar,
  shown,
  tab,
  tile,
  viewerAction,
  viewerReady,
} from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";

/** Escape closes the details panel first when it is shown, then the viewer. */
async function leaveViewer(page: Page) {
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/images$/, { timeout: 500 });
  }).toPass();
  await expect(action(page, "Recreate")).toBeHidden();
}

// The composer has specs of its own, so results here are made through the API.

test("A result opens in the viewer and Escape returns to the gallery", async ({
  page,
  request,
}) => {
  const prompt = unique("An amber bird");
  const [media] = (await generate(request, { prompt })).results;
  await openResults(page, prompt);
  await tile(page, media!).click();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
  await viewerReady(page);
  await leaveViewer(page);
  await expect(tile(page, media!)).toBeVisible();
});

test("A chat's generation shows as tiles that open the viewer over the chat and close back to it", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Tiles");
  await openChat(page, { id, title });
  const prompt = unique("A harbour at dawn");
  await say(
    page,
    `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"], count: 2 })}`,
  );
  const tiles = log(page).locator(`a[data-id]${shown}`);
  await expect(tiles).toHaveCount(2);
  await tiles.first().click();
  await expect(page).toHaveURL(new RegExp(`/images/\\d+\\?from=/chat/${id}&ids=\\d+,\\d+$`));
  await viewerReady(page);
  await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(`/chat/${id}$`), { timeout: 500 });
  }).toPass();
  await expect(tiles).toHaveCount(2);
  await page.goBack();
  await expect(page).not.toHaveURL(new RegExp(`/chat/${id}$`));
});

test("The header's tabs switch between Images and Videos", async ({ page }) => {
  await open(page, "/images");
  await tab(page, "Videos").click();
  await expect(page).toHaveURL(/\/videos$/);
  await tab(page, "Images").click();
  await expect(page).toHaveURL(/\/images$/);
});

test("A deleted result is gone for good", async ({ page, request }) => {
  const prompt = unique("A tin lantern");
  const [media] = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await tile(page, media!).click();
  await viewerReady(page);
  await viewerAction(page, "Delete");
  await page
    .getByRole("dialog", { name: "Delete Item", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  // Deleting leaves the viewer on a neighbour, so the gallery is opened afresh once it has.
  await expect(page).toHaveURL(
    (url) => /^\/images\/\d+$/.test(url.pathname) && !url.pathname.endsWith(`/${media}`),
  );
  await viewerReady(page);
  await open(page, "/images");
  await expect(tile(page, media!)).toBeHidden();
  expect((await request.get(`/api/media/${media}`)).status()).toBe(404);
});

test("The account menu opens Settings", async ({ page }) => {
  await open(page, "/images");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings/);
});

test("Compare on a selection compares the selected images as they are", async ({
  page,
  request,
}) => {
  const prompt = unique("A compared shell");
  const [first, second] = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, first!).click();
  await tile(page, second!).click();
  const bar = selectionBar(page);
  await expect(bar).toContainText("2 Selected");
  if (isPhone(page)) {
    await bar.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Compare", exact: true }).tap();
  } else {
    await bar.getByRole("button", { name: "Compare", exact: true }).click();
  }
  await expect(page).toHaveURL(/\/compare\/\d+$/);
  const id = new URL(page.url()).pathname.split("/").pop();
  const response = await request.get(`/api/plugins/compare/comparisons/${id}`);
  const { variants } = (await response.json()) as { variants: { media: { id: number }[] }[] };
  expect(variants.map((v) => v.media[0]?.id).sort()).toEqual([first, second].sort());
  // Back returns to the selection as it was.
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(bar).toContainText("2 Selected");
});

test("A cold start loads the first screen's pictures before any animation frame", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.requestAnimationFrame = () => 0;
  });
  await open(page, "/images");
  // Other parallel specs may add or delete the newest tile while this runs, so check atomically.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const img = document.querySelector<HTMLImageElement>(
          "a[data-id]:not([inert] *, .page-view[data-hidden] *) img",
        );
        return img
          ? { loading: img.loading, complete: img.complete, loaded: img.naturalWidth > 0 }
          : null;
      }),
    )
    .toEqual({ loading: "eager", complete: true, loaded: true });
});
