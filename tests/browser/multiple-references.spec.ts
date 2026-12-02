import { expect, test } from "@playwright/test";

import type { Profile } from "../../frontend/src/types";
import {
  closeReferences,
  create,
  finishTyping,
  fixtures,
  image,
  openReferenceChoices,
  pressGenerate,
  profiles,
  serveProfiles,
  showReferenceStack,
  showUploads,
  stamp,
} from "./fixtures";

test("Multiple owned references preserve order, role identity and capacity through generation", async ({
  page,
}) => {
  const state = await fixtures(page);
  const profile: Profile = {
    ...profiles[0],
    mediaInputs: [
      { id: "images", label: "Inputs", max: 2 },
      { id: "end", label: "End", role: "end" },
    ],
  };
  await serveProfiles(page, [profile]);
  for (const id of ["first", "second", "third"])
    state.gallery.push({
      id,
      jobId: `job-${id}`,
      type: "image",
      status: "done",
      prompt: `${id} study`,
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    });
  await page.route("**/api/reference-assets/from-gallery", (route) => {
    const body = route.request().postDataJSON();
    return route.fulfill({
      json: {
        asset: {
          id: `asset-${body.galleryItemId}`,
          galleryItemId: body.galleryItemId,
          name: "private-upload-name.png",
          url: image,
          thumbnailUrl: image,
          width: 1024,
          height: 1024,
        },
      },
    });
  });
  await create(page);
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Combine these reference compositions");
  const picker = await openReferenceChoices(page);
  const slots = page.getByRole("group", { name: "Reference Slots", exact: true });
  // Taps fill the next empty slot: both Inputs, then End, which returns phones to the stack.
  for (const name of ["first", "second", "third"])
    await picker
      .getByRole("button", {
        name: `Use reference: ${name[0].toUpperCase()}${name.slice(1)} Study`,
        exact: true,
      })
      .click();
  await expect(slots.getByRole("button", { name: "Reference 3 · End", exact: true })).toBeVisible();
  // With every slot filled, a selected image can still be removed.
  await expect(
    (await openReferenceChoices(page)).getByRole("button", {
      name: "Remove reference: First Study",
      exact: true,
    }),
  ).toBeEnabled();
  await showReferenceStack(page);
  await slots.getByRole("button", { name: "Reference 1 · Inputs", exact: true }).click();
  await page
    .getByRole("menu", { name: "Reference 1 · Inputs", exact: true })
    .getByRole("menuitem", { name: "Move Later", exact: true })
    .click();
  await slots.getByRole("button", { name: "Reference 3 · End", exact: true }).click();
  await page
    .getByRole("menu", { name: "Reference 3 · End", exact: true })
    .getByRole("menuitem", { name: "Replace", exact: true })
    .click();
  await expect(
    slots.getByRole("button", { name: "Reference 3 · End", exact: true }),
  ).toHaveAttribute("data-target", "true");
  await (
    await openReferenceChoices(page)
  )
    .getByRole("button", { name: "Use reference: First Study", exact: true })
    .click();
  await closeReferences(page);
  await expect(page.getByRole("dialog", { name: "References", exact: true })).toBeHidden();
  await expect(page.getByRole("img", { name: "Reference 1 · Inputs", exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Reference 3 · End", exact: true })).toBeVisible();
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  const expected = [
    { assetId: "asset-second", slot: "images" },
    { assetId: "asset-first", slot: "images" },
    { assetId: "asset-first", slot: "end" },
  ];
  expect(state.jobs[0].input.referenceAssets).toEqual(expected);
  expect(
    state.jobs[0].input.referenceDetails.map((asset: any) => ({
      assetId: asset.id,
      slot: asset.slot,
    })),
  ).toEqual(expected);
});

test("Removing a picked reference keeps its upload, one upload fills several slots, and the picker deletes nothing", async ({
  page,
  isMobile,
}) => {
  const state = await fixtures(page);
  const profile: Profile = {
    ...profiles[0],
    mediaInputs: [
      { id: "images", label: "Inputs", max: 2 },
      { id: "end", label: "End", role: "end" },
    ],
  };
  await serveProfiles(page, [profile]);
  state.gallery.push({
    id: "kept",
    jobId: "kept-job",
    type: "image",
    status: "done",
    prompt: "Kept gallery result",
    url: image,
    thumbnailUrl: image,
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  for (const id of ["owned-upload", "another-upload"])
    state.gallery.push({
      id,
      uploaded: true,
      type: "image",
      status: "done",
      prompt: "",
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    });
  await create(page);
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Keep the gallery reference");
  const picker = await openReferenceChoices(page);
  await picker
    .getByRole("button", { name: "Use reference: Kept Gallery Result", exact: true })
    .click();
  // Uploads are deleted in the gallery, not here.
  await showUploads(page);
  await expect(
    picker.getByRole("button", { name: "Use reference: Upload 1", exact: true }),
  ).toBeVisible();
  await expect(picker.getByRole("button", { name: /Delete/ })).toHaveCount(0);
  await showReferenceStack(page);
  const slots = page.getByRole("group", { name: "Reference Slots", exact: true });
  // One upload can fill several slots: choose the slot, then the image; each pick returns to the
  // stack on phones.
  for (const slot of ["Slot 3 · End", "Slot 2 · Inputs"]) {
    await slots.getByRole("button", { name: slot, exact: true }).click();
    await (
      await openReferenceChoices(page)
    )
      .getByRole("button", { name: "Use reference: Upload 1", exact: true })
      .click();
    await showReferenceStack(page);
  }
  await expect(slots.getByRole("button", { name: "Reference 3 · End", exact: true })).toBeVisible();
  const placed = slots.getByRole("button", { name: "Reference 2 · Inputs", exact: true });
  const menu = page.getByRole("menu", { name: "Reference 2 · Inputs", exact: true });
  if (!isMobile) {
    await placed.press("ContextMenu");
    await expect(menu.getByRole("menuitem", { name: "Replace", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await placed.click({ button: "right" });
  } else await placed.tap();
  await menu.getByRole("menuitem", { name: "Remove", exact: true }).click();
  await expect(slots.getByRole("button", { name: "Slot 2 · Inputs", exact: true })).toBeVisible();
  expect(state.gallery.filter((item) => item.uploaded)).toHaveLength(2);
  await closeReferences(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toEqual([
    { assetId: "asset-kept", slot: "images" },
    { assetId: "asset-owned-upload", slot: "end" },
  ]);
});

test("Each reference takes one Strength: a guiding one its own, an img2img start image the denoise", async ({
  page,
}) => {
  const state = await fixtures(page);
  const profile: Profile = {
    ...profiles[0],
    capabilities: { ...profiles[0].capabilities, denoise: true },
    mediaInputs: [
      { id: "image", label: "Image" },
      {
        id: "style",
        label: "Style",
        role: "style",
        strength: { min: 0, max: 2, step: 0.05, default: 0.6 },
      },
    ],
  };
  await serveProfiles(page, [profile]);
  for (const id of ["first", "second"])
    state.gallery.push({
      id,
      jobId: `job-${id}`,
      type: "image",
      status: "done",
      prompt: `${id} study`,
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    });
  await page.route("**/api/reference-assets/from-gallery", (route) => {
    const body = route.request().postDataJSON();
    return route.fulfill({
      json: {
        asset: {
          id: `asset-${body.galleryItemId}`,
          galleryItemId: body.galleryItemId,
          name: "upload.png",
          url: image,
          thumbnailUrl: image,
          width: 1024,
          height: 1024,
        },
      },
    });
  });
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lighthouse at dusk");
  const choices = await openReferenceChoices(page);
  for (const name of ["first", "second"])
    await choices
      .getByRole("button", {
        name: `Use reference: ${name[0].toUpperCase()}${name.slice(1)} Study`,
        exact: true,
      })
      .click();
  // Filling both slots returns phones to the stack, which holds each reference's Strength.
  await showReferenceStack(page);
  const picker = page.getByRole("region", { name: "Reference Stack", exact: true });
  // The test profile doesn't edit with its references, so the first one is where the result starts.
  await expect(picker.getByText("Start Image", { exact: true })).toBeVisible();
  await picker
    .getByRole("textbox", { name: "Reference 1 · Image Strength", exact: true })
    .fill("0.4");
  const strength = picker.getByRole("textbox", {
    name: "Reference 2 · Style Strength",
    exact: true,
  });
  await expect(strength).toHaveValue("0.6");
  await strength.fill("1.2");
  await closeReferences(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toEqual([
    { assetId: "asset-first", slot: "image" },
    { assetId: "asset-second", slot: "style", strength: 1.2 },
  ]);
  expect(state.jobs[0].input.denoise).toBe(0.4);
});

test("A video slot takes a whole Gallery video, while picture slots keep taking images", async ({
  page,
}) => {
  const state = await fixtures(page);
  const profile: Profile = {
    ...profiles[1],
    mediaInputs: [
      { id: "image", label: "Reference" },
      { id: "clip", kind: "video", label: "Video" },
    ],
  };
  await serveProfiles(page, [profiles[0], profile]);
  state.gallery.push(
    {
      id: "still",
      jobId: "job-still",
      type: "image",
      status: "done",
      prompt: "Harbour Still",
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    },
    {
      id: "wave",
      jobId: "job-wave",
      type: "video",
      status: "done",
      prompt: "Rolling Wave",
      url: "/test-media/wave.mp4",
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    },
  );
  const placements: unknown[] = [];
  await page.route("**/api/reference-assets/from-gallery", (route) => {
    const body = route.request().postDataJSON();
    placements.push(body);
    return route.fulfill({
      json: {
        asset: {
          id: `asset-${body.galleryItemId}`,
          galleryItemId: body.galleryItemId,
          name: body.galleryItemId,
          url: image,
          thumbnailUrl: image,
          width: 1024,
          height: 1024,
        },
      },
    });
  });
  await page.goto("/videos?compose=1");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("<Video 1> at dusk");
  await finishTyping(page);
  // Choosing the Video slot offers the Gallery's videos, placed whole.
  await openReferenceChoices(page);
  await showReferenceStack(page);
  await page
    .getByRole("group", { name: "Reference Slots", exact: true })
    .getByRole("button", { name: "Slot 2 · Video", exact: true })
    .click();
  const choices = await openReferenceChoices(page);
  await expect(
    choices.getByRole("button", { name: "Use reference: Harbour Still", exact: true }),
  ).toHaveCount(0);
  await choices.getByRole("button", { name: "Use reference: Rolling Wave", exact: true }).click();
  await closeReferences(page);
  await pressGenerate(page, "Generate Video");
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(placements).toEqual([{ galleryItemId: "wave", clip: true }]);
  expect(state.jobs[0].input.referenceAssets).toEqual([{ assetId: "asset-wave", slot: "clip" }]);
});

test("Reference in Composer fills the model's free reference places in order @shared", async ({
  page,
}) => {
  const state = await fixtures(page);
  await serveProfiles(page, [
    { ...profiles[0], mediaInputs: [{ id: "images", label: "Inputs", max: 2 }] },
  ]);
  for (const name of ["First", "Second", "Third"])
    state.gallery.push({
      id: name.toLowerCase(),
      jobId: `job-${name}`,
      type: "image",
      status: "done",
      prompt: `${name} Study`,
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    });
  const requested: string[] = [];
  await page.route("**/api/reference-assets/from-gallery", (route) => {
    const { galleryItemId } = route.request().postDataJSON();
    requested.push(galleryItemId);
    return route.fulfill({
      json: { asset: { id: `asset-${galleryItemId}`, galleryItemId, url: image } },
    });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Select Items", exact: true }).click();
  for (const name of ["First", "Second", "Third"])
    await page.getByRole("button", { name: `Select image: ${name} Study`, exact: true }).click();
  await page.getByRole("button", { name: "Reference in Composer", exact: true }).click();
  // Two places and no roomier model, so two of the three go in, one after the other.
  await expect(page.getByRole("img", { name: /^Reference [12] · Inputs$/ })).toHaveCount(2);
  expect(requested).toHaveLength(2);
  await expect(
    page.getByText("Left out 1 image: the model has no room for more references.", {
      exact: true,
    }),
  ).toBeVisible();
});
