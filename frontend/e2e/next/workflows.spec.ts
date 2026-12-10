import type { Page } from "@playwright/test";

import { expect, generate, open, test, unique } from "../fixtures";
import { action, chooseView, pick, tile, viewerReady } from "./helpers";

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

test("The header's tabs switch between Images and Videos", async ({ page }) => {
  await open(page, "/images");
  await page.getByRole("tab", { name: "Videos", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
  await page.getByRole("tab", { name: "Images", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
});

test("A deleted result moves to Trash and comes back from it", async ({
  browserName,
  page,
  request,
}) => {
  // Parity gap: on WebKit phones the gallery stays inert after the viewer closes.
  test.fixme(browserName === "webkit", "The gallery stays inert after the viewer closes.");
  const [media] = (await generate(request, { prompt: unique("A tin lantern") })).results;
  await open(page, "/images");
  await tile(page, media!).click();
  await viewerReady(page);
  await action(page, "More").click();
  await pick(page, "Delete…");
  const confirm = page.getByRole("dialog", { name: "Move to Trash", exact: true });
  await expect(confirm).toContainText("Items stay in Trash until you delete them permanently.");
  await confirm.getByRole("button", { name: "Move to Trash", exact: true }).click();
  await expect(confirm).toBeHidden();
  await leaveViewer(page);
  await expect(tile(page, media!)).toBeHidden();

  await chooseView(page, "Trash");
  await tile(page, media!).click();
  await viewerReady(page);
  await action(page, "More").click();
  await pick(page, "Restore");
  await leaveViewer(page);
  await chooseView(page, "All");
  await expect(tile(page, media!)).toBeVisible();
});

test("The account menu opens Settings", async ({ page }) => {
  await open(page, "/images");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings/);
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
