import { expect, test } from "@playwright/test";

import {
  closeLoras,
  closeReferences,
  combinedImageProfile,
  create,
  fixtures,
  image,
  openLoraChoices,
  openReferenceChoices,
  pressGenerate,
  serveProfiles,
  showUploads,
} from "./fixtures";

test("A text-only Radiance default sends a run with references to ComfyUI", async ({ page }) => {
  const state = await fixtures(page);
  const profile = combinedImageProfile(0);
  const radiance = profile.backendOptions!.find((option) => option.id === "radiance")!.profile!;
  radiance.options = { ...radiance.options, loras: [] };
  await serveProfiles(page, [profile]);
  await page.route("**/api/reference-assets/upload", (route) =>
    route.fulfill({
      json: {
        asset: {
          id: "radiance-reference",
          name: "reference.png",
          url: image,
          thumbnailUrl: image,
          width: 1024,
          height: 1024,
        },
      },
    }),
  );
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Follow the reference");
  // Its Radiance block takes no LoRA runs, so the picker already offers ComfyUI's stack.
  await openLoraChoices(page);
  await expect(page.getByRole("button", { name: "Detail Slider", exact: true })).toBeVisible();
  await closeLoras(page);
  const picker = await openReferenceChoices(page);
  await showUploads(page);
  await picker.locator('input[type="file"]').setInputFiles({
    name: "reference.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(
    page.getByRole("button", { name: "Reference 1 · Reference Image", exact: true }),
  ).toBeVisible();
  await closeReferences(page);
  // The reference moves the run to ComfyUI, with its controls and limits.
  await openLoraChoices(page);
  await expect(page.getByRole("button", { name: "Detail Slider", exact: true })).toBeVisible();
  await closeLoras(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toHaveLength(1);
});
