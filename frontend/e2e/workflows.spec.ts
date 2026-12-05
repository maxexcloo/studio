import { type Page } from "@playwright/test";

import {
  chooseView,
  expandComposer,
  expect,
  openDetails,
  submitPrompt,
  test,
  tile,
  unique,
  viewer,
} from "./fixtures";

async function closeViewer(page: Page) {
  await viewer(page).getByRole("button", { name: "Close Generation", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
}

test("A prompt goes from the composer to a result, the viewer and back to the gallery", async ({
  page,
}) => {
  const prompt = unique("An amber bird");
  await page.goto("/images");
  await submitPrompt(page, prompt);
  await expect(page).toHaveURL(/\/images$/);

  await tile(page, prompt).click();
  await expect(viewer(page)).toBeVisible();
  await expect(page).toHaveURL(/\/images\/\d+$/);
  const details = await openDetails(page, prompt);
  await expect(details.getByText(prompt, { exact: true }).last()).toBeVisible();

  if (await page.getByRole("button", { name: "Close Details", exact: true }).isVisible())
    await page.getByRole("button", { name: "Close Details", exact: true }).click();
  await closeViewer(page);
  await expect(page).toHaveURL(/\/images$/);
  await expect(tile(page, prompt)).toBeVisible();
});

test("Images and Videos each open their own composer output", async ({ page }) => {
  await page.goto("/images");
  await page
    .getByRole("navigation", { name: "Creative Modes", exact: true })
    .getByRole("link", { name: "Videos", exact: true })
    .click();
  await expect(page).toHaveURL(/\/videos$/);
  const composer = await expandComposer(page);
  await expect(composer.getByRole("button", { name: "Generate Video", exact: true })).toBeVisible();
});

test("A deleted result moves to Trash and comes back from it", async ({ page }) => {
  const prompt = unique("A tin lantern");
  await page.goto("/images");
  await submitPrompt(page, prompt);
  await tile(page, prompt).click();
  await viewer(page).getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Image", exact: true });
  await expect(confirm).toContainText("You can restore it from Trash.");
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
  await expect(tile(page, prompt)).toBeHidden();

  await chooseView(page, "Trash");
  await tile(page, prompt).click();
  await viewer(page).getByRole("button", { name: "Restore", exact: true }).click();
  await expect(viewer(page).getByRole("button", { name: "Restore", exact: true })).toBeHidden();
  await closeViewer(page);
  await chooseView(page, "Gallery");
  await expect(tile(page, prompt)).toBeVisible();
});
