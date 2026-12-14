import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { action, chooseView, pick, selectionBar, tile, viewerReady } from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";

/** Escape closes the details panel first when it is shown, then the viewer. */
async function leaveViewer(page: Page) {
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/images$/, { timeout: 500 });
  }).toPass();
  await expect(action(page, "Recreate")).toBeHidden();
}

// The composer is rebuilt apart from these journeys, so results are made through the API.

test("A result opens in the viewer and Escape returns to the gallery", async ({
  page,
  request,
}) => {
  const [media] = (await generate(request, { prompt: unique("An amber bird") })).results;
  await open(page, "/images");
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
  await openChat(page, title);
  const prompt = unique("A harbour at dawn");
  await say(
    page,
    `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"], count: 2 })}`,
  );
  const tiles = log(page).locator('[role="button"][data-id]');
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
  await page.getByRole("tab", { name: "Videos", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
  await page.getByRole("tab", { name: "Images", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
});

test("A deleted result moves to Trash and comes back from it", async ({ page, request }) => {
  const [media] = (await generate(request, { prompt: unique("A tin lantern") })).results;
  await open(page, "/images");
  await tile(page, media!).click();
  await viewerReady(page);
  await action(page, "More").click();
  await pick(page, "Move to Trash");
  await expect(page.getByText("Moved to Trash", { exact: true })).toBeVisible();
  // Deleting leaves the viewer on a neighbour, so the gallery is opened afresh.
  await open(page, "/images");
  await expect(tile(page, media!)).toBeHidden();

  await chooseView(page, "Trash");
  await tile(page, media!).click();
  await viewerReady(page);
  await action(page, "More").click();
  await pick(page, "Restore");
  await open(page, "/images");
  await chooseView(page, "All Images");
  await expect(tile(page, media!)).toBeVisible();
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
  const [first] = (await generate(request, { prompt: unique("A compared shell") })).results;
  const [second] = (await generate(request, { prompt: unique("A compared stone") })).results;
  await open(page, "/images");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, first!).click();
  await tile(page, second!).click();
  const bar = selectionBar(page);
  await expect(bar).toContainText("2 Selected");
  const compare = page.getByRole("menuitem", { name: "Compare", exact: true });
  if (isPhone(page)) {
    await bar.getByRole("button", { name: "More Actions", exact: true }).click();
    await pick(page, "Recreate");
    // A mouse moving into the submenu reads to Kobalte as leaving the menu, so phones tap.
    await compare.tap();
  } else {
    await bar.getByRole("button", { name: "Recreate", exact: true }).click();
    await compare.click();
  }
  await expect(page).toHaveURL(/\/compare\/\d+$/);
  const id = new URL(page.url()).pathname.split("/").pop();
  const response = await request.get(`/api/plugins/compare/comparisons/${id}`);
  const { variants } = (await response.json()) as { variants: { media: { id: number }[] }[] };
  expect(variants.map((v) => v.media[0]?.id).sort()).toEqual([first, second].sort());
});

// Parity gap: tiles load lazily, so a cold start before any animation frame leaves pictures unloaded.
test.fixme("A cold start loads the first screen's pictures before any animation frame", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.requestAnimationFrame = () => 0;
  });
  await open(page, "/images");
  const first = page.locator('[role="button"][data-id] img').first();
  await expect(first).toHaveJSProperty("loading", "eager");
  await expect(first).toHaveJSProperty("complete", true);
});
