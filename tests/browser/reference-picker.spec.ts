import { type Page, expect, test } from "@playwright/test";

import type { Profile } from "../../frontend/src/types";
import {
  closeReferences,
  create,
  expandComposer,
  finishTyping,
  fixtures,
  image,
  openReferenceChoices,
  pickerTab,
  pressGenerate,
  profiles,
  serveProfiles,
  showReferenceStack,
  showUploads,
  stamp,
} from "./fixtures";

async function setup(page: Page, { openComposer = true } = {}) {
  const state = await fixtures(page);
  const profile: Profile = {
    ...profiles[0],
    mediaInputs: [
      { id: "start", label: "Start", role: "start", required: true },
      { id: "images", label: "Style", max: 2 },
      { id: "end", label: "End", role: "end" },
    ],
  };
  await serveProfiles(page, [profile]);
  for (const prompt of ["Alpha", "Beta"])
    state.gallery.push({
      id: prompt.toLowerCase(),
      jobId: `job-${prompt}`,
      type: "image",
      status: "done",
      prompt,
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    });
  if (openComposer) {
    await create(page);
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Combine the references");
  }
  return state;
}

test("Reference slots fill by tap, targeted drop and paste, and pasted files list under Uploads", async ({
  page,
  isMobile,
}) => {
  const state = await setup(page);
  await page.getByRole("button", { name: "Choose References", exact: true }).click();
  if (isMobile)
    await expect(page.getByRole("dialog", { name: "Add References", exact: true })).toBeVisible();
  await showReferenceStack(page);
  const slots = page.getByRole("group", { name: "Reference Slots", exact: true });
  for (const name of ["Slot 1 · Start · Required", "Slot 2 · Style", "Slot 3 · End"])
    await expect(slots.getByRole("button", { name, exact: true })).toBeVisible();
  // The stack counts its references against the profile's slots.
  await expect(page.getByLabel("0 of 4 References", { exact: true })).toBeVisible();
  const picker = await openReferenceChoices(page);
  await picker.getByRole("button", { name: "Use reference: Alpha", exact: true }).click();
  await expect(
    slots.getByRole("button", { name: "Reference 1 · Start", exact: true }),
  ).toBeVisible();
  const beta = picker.getByRole("button", { name: "Use reference: Beta", exact: true });
  const end = slots.getByRole("button", { name: "Slot 3 · End", exact: true });
  // Desktop drags onto a specific slot; touch chooses the slot in the stack, which opens the
  // choices, then taps.
  if (isMobile) {
    await showReferenceStack(page);
    await end.click();
    await beta.click();
  } else await beta.dragTo(end);
  await expect(slots.getByRole("button", { name: "Reference 3 · End", exact: true })).toBeVisible();
  await closeReferences(page);
  // A file pasted anywhere in the composer fills the next empty slot.
  await page.getByRole("textbox", { name: "Prompt", exact: true }).evaluate((prompt) => {
    const data = new DataTransfer();
    data.items.add(new File(["fixture"], "pasted.png", { type: "image/png" }));
    prompt.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(page.getByRole("img", { name: "Reference 2 · Style", exact: true })).toBeVisible();
  // The pasted file is an uploaded gallery image, shown only under the Uploads filter.
  expect(state.gallery.find((item) => item.id === "upload")?.uploaded).toBe(true);
  await openReferenceChoices(page);
  await expect(picker.getByRole("button", { name: /reference: Alpha$/ })).toBeVisible();
  await expect(picker.getByRole("button", { name: /reference: Upload/ })).toHaveCount(0);
  await showUploads(page);
  await expect(
    picker.getByRole("button", { name: "Remove reference: Upload 1", exact: true }),
  ).toBeVisible();
  await expect(picker.getByRole("button", { name: /reference: Alpha/ })).toHaveCount(0);
  await closeReferences(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toEqual([
    { assetId: "asset-alpha", slot: "start" },
    { assetId: "asset-upload", slot: "images" },
    { assetId: "asset-beta", slot: "end" },
  ]);
});

test("Escape closes only the innermost reference layer; selection applies at once", async ({
  page,
  isMobile,
}) => {
  await setup(page);
  const chip = page.getByRole("button", { name: "Choose References", exact: true });
  const picker = await openReferenceChoices(page);
  const popup = page.getByRole("dialog", { name: "References", exact: true });
  await picker.getByRole("button", { name: "Use reference: Alpha", exact: true }).click();
  await expect(page.getByRole("button", { name: "Use References", exact: true })).toHaveCount(0);
  if (isMobile) {
    await showReferenceStack(page);
    await page.getByRole("button", { name: "Close References", exact: true }).click();
    await expect(popup).toBeHidden();
    await expect(page.getByRole("img", { name: "Reference 1 · Start", exact: true })).toBeVisible();
    return;
  }
  await popup.getByRole("button", { name: "Reference 1 · Start", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Reference 1 · Start", exact: true });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "Filter Gallery", exact: true }).click();
  const models = picker.getByRole("textbox", { name: "Search Models", exact: true });
  await models.click();
  // Each Escape closes the topmost layer: the filters, then the picker.
  await models.press("Escape");
  await expect(page.getByRole("dialog", { name: "Filter Gallery", exact: true })).toBeHidden();
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await expect(chip).toBeFocused();
  await expect(page.getByRole("region", { name: "Generate", exact: true })).toBeVisible();
});

test("The compact composer expands on interaction and keeps picked or dragged references", async ({
  page,
}, testInfo) => {
  const state = await fixtures(page);
  state.gallery.push(
    ...["Picked Study", "Dragged Study"].map((prompt, index) => ({
      id: `reference-${index}`,
      jobId: `source-${index}`,
      type: "image",
      status: "done",
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      prompt,
      settings: { profileId: "image:test" },
    })),
  );
  await page.goto("/");
  if (testInfo.project.use.isMobile) await expandComposer(page);
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Preserve the working direction");
  await finishTyping(page);
  if (!testInfo.project.use.isMobile) await expandComposer(page);
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
  await (
    await openReferenceChoices(page)
  )
    .getByRole("button", { name: "Use reference: Picked Study", exact: true })
    .click();
  await closeReferences(page);
  await expect(page.getByRole("dialog", { name: "References", exact: true })).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "Preserve the working direction",
  );
  await expect(page.getByRole("img", { name: "Reference 1", exact: true })).toBeVisible();
  expect(state.referenceRequests[0].galleryItemId).toBe("reference-0");
  if (testInfo.project.use.isMobile) await page.keyboard.press("Escape");
  else await page.getByRole("link", { name: "Images", exact: true }).first().click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toBeVisible();
  if (!testInfo.project.use.isMobile) {
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await page
      .getByRole("button", { name: "Open image: Dragged Study", exact: true })
      .dispatchEvent("dragstart", { dataTransfer: transfer });
    await page
      .locator("[data-composer-dock]")
      .dispatchEvent("dragover", { dataTransfer: transfer });
    await page.locator("[data-composer-dock]").dispatchEvent("drop", { dataTransfer: transfer });
    await expect.poll(() => state.referenceRequests.length).toBe(2);
    expect(state.referenceRequests[1].galleryItemId).toBe("reference-1");
  }
});

test("Reference slots preserve optional End-only inputs and reuse one asset in two roles", async ({
  page,
}) => {
  const state = await fixtures(page);
  const profile = {
    ...profiles[0],
    id: "image:slots",
    mediaInputs: [
      { id: "start", label: "Start", required: false, max: 1 },
      { id: "end", label: "End", required: false, max: 1 },
    ],
  };
  await serveProfiles(page, [profile]);
  state.gallery.push({
    id: "slot-source",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "Slot Source",
    width: 1024,
    height: 1024,
  });
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("End-only study");
  await openReferenceChoices(page);
  await showReferenceStack(page);
  await page.getByRole("button", { name: "Slot 2 · End", exact: true }).click();
  await page.getByRole("button", { name: "Use reference: Slot Source", exact: true }).click();
  await closeReferences(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toEqual([
    { assetId: "asset-slot-source", slot: "end" },
  ]);
  await expandComposer(page);
  // A second tap removes a selected image; choosing a slot first places it there too.
  await expect(
    (await openReferenceChoices(page)).getByRole("button", {
      name: "Remove reference: Slot Source",
      exact: true,
    }),
  ).toBeVisible();
  await showReferenceStack(page);
  await page.getByRole("button", { name: "Slot 1 · Start", exact: true }).click();
  await (
    await openReferenceChoices(page)
  )
    .getByRole("button", { name: "Use reference: Slot Source", exact: true })
    .click();
  await closeReferences(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(2);
  expect(state.jobs[1].input.referenceAssets).toEqual([
    { assetId: "asset-slot-source", slot: "start" },
    { assetId: "asset-slot-source", slot: "end" },
  ]);
});

test("Owned uploads can be reused from the Uploads filter without another upload", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push({
    id: "past-upload",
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
    .fill("Reuse an earlier photograph");
  await openReferenceChoices(page);
  await showUploads(page);
  await page.getByRole("button", { name: "Use reference: Upload 1", exact: true }).click();
  await closeReferences(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toEqual([
    { assetId: "asset-past-upload", slot: "image" },
  ]);
  expect(state.referenceRequests).toEqual([{ galleryItemId: "past-upload" }]);
  expect(state.gallery.filter((item) => item.uploaded)).toHaveLength(1);
  expect(
    state.galleryRequests.some((search) => new URLSearchParams(search).get("uploads") === "1"),
  ).toBe(true);
});

test("An image shared to the installed app opens the composer with it as a reference", async ({
  page,
}) => {
  await fixtures(page);
  await page.goto("/images?compose=1&shared=shared-asset");
  await expect(page.getByRole("img", { name: "Reference 1", exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/images$/);
});

test("An incoming shared image can be retried after changing models @shared", async ({ page }) => {
  await fixtures(page);
  const unsupported: Profile = {
    ...profiles[0],
    id: "image:prompt-only",
    label: "Video Reference Only",
    mediaInputs: [{ id: "clip", kind: "video" }],
  };
  await serveProfiles(page, [unsupported, profiles[0]]);
  await page.goto("/images?compose=1&shared=shared-asset");
  const error = page.getByText("Couldn't Add Shared Image", { exact: true });
  await expect(error).toBeVisible();
  await page.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("option", { name: /Image Quality/ }).click();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("img", { name: "Reference 1", exact: true }).first()).toBeVisible();
  await expect(error).toBeHidden();
});

test("Pasting a file in References fills the next slot", async ({ page }) => {
  const state = await setup(page);
  const picker = await openReferenceChoices(page);
  await picker.getByRole("textbox", { name: "Search Gallery", exact: true }).evaluate((search) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["fixture"], "pasted.png", { type: "image/png" }));
    search.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  });
  await expect(
    page
      .getByRole("group", { name: "Reference Slots", exact: true })
      .getByRole("button", { name: "Reference 1 · Start", exact: true }),
  ).toBeVisible();
  expect(state.gallery.find((item) => item.id === "upload")?.uploaded).toBe(true);
});

test("Gallery and References sort media through separate remembered choices", async ({ page }) => {
  const state = await setup(page, { openComposer: false });
  state.gallery[1].createdAt = "2025-01-01T00:00:00Z";
  await page.goto("/images");
  await page.getByRole("button", { name: "Sort Gallery", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Oldest First", exact: true }).click();
  const gallery = page.getByRole("button", { name: /^Open image: (Alpha|Beta)$/ });
  await expect(gallery.first()).toHaveAccessibleName("Open image: Beta");
  state.gallery[0].rating = "disliked";
  await page.getByRole("button", { name: "Sort Gallery", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Disliked First", exact: true }).click();
  await expect(gallery.first()).toHaveAccessibleName("Open image: Alpha");
  await expect(gallery).toHaveCount(2);
  delete state.gallery[0].rating;
  await create(page);
  const picker = await openReferenceChoices(page);
  const options = picker.getByRole("button", { name: /^Use reference: (Alpha|Beta)$/ });
  await expect(options.first()).toHaveAccessibleName("Use reference: Alpha");
  const sort = picker.getByRole("button", { name: "Sort References", exact: true });
  await sort.click();
  await page.getByRole("menuitemradio", { name: "Oldest First", exact: true }).click();
  await expect(options.first()).toHaveAccessibleName("Use reference: Beta");
  await closeReferences(page);
  await openReferenceChoices(page);
  await expect(options.first()).toHaveAccessibleName("Use reference: Beta");
});

test("Full-screen references show the selected model and open Details", async ({ page }) => {
  const state = await setup(page);
  state.gallery[0].settings = { profileName: "Reference Model" };
  await create(page);
  const picker = await openReferenceChoices(page);
  await picker
    .getByRole("listitem")
    .filter({
      has: page.getByRole("button", { name: "Use reference: Alpha", exact: true }),
    })
    .getByRole("button", { name: "Preview", exact: true })
    .click();
  const preview = page.getByRole("dialog", { name: "Preview", exact: true });
  const header = preview.getByRole("group", { name: "Viewer Header", exact: true });
  await expect(header.getByText(/^Reference Model( · |$)/)).toBeVisible();
  const details = header.getByRole("button", { name: "Generation Details", exact: true });
  await details.click();
  if (test.info().project.use.isMobile) {
    const closeDetails = page.getByRole("button", { name: "Close Details", exact: true });
    await expect(closeDetails).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(closeDetails).toBeHidden();
    await expect(preview).toBeVisible();
  } else {
    await expect(preview.getByRole("complementary", { name: "Generation Details" })).toBeVisible();
    await details.click();
  }
});

test("The reference grid pages and virtualises as it scrolls, and a tile previews above it", async ({
  page,
}) => {
  await setup(page, { openComposer: false });
  const fullPrompt = `Result 147, ${"A quiet harbour beneath a wide evening sky. ".repeat(24)}`;
  const items = Array.from({ length: 150 }, (_, index) => ({
    id: `result-${index}`,
    jobId: `job-${index}`,
    type: "image",
    status: "done",
    prompt: index === 147 ? fullPrompt : `Result ${index}`,
    title: `Result ${index}`,
    settings: { profileName: "Reference Model" },
    url: image,
    thumbnailUrl: image,
    width: 1024,
    height: 1024,
    createdAt: stamp,
  }));
  let recovered = false;
  await page.route("**/api/gallery?**", async (route) => {
    const start = Number(new URL(route.request().url()).searchParams.get("cursor") || 0);
    if (start === 120 && !recovered)
      return route.fulfill({ status: 503, json: { error: "Fixture next page is offline" } });
    const end = start + 60;
    await route.fulfill({
      json: {
        items: items.slice(start, end),
        nextCursor: String(end),
        hasMore: end < items.length,
      },
    });
  });
  await create(page);
  const picker = await openReferenceChoices(page);
  const grid = picker.getByRole("list", { name: "References Choices", exact: true });
  await expect(grid.getByRole("button", { name: "Use reference: Result 0" })).toBeVisible();
  const toEnd = () =>
    grid.evaluate((element) => {
      const viewport = element.closest<HTMLElement>(".mantine-ScrollArea-viewport")!;
      viewport.scrollTop = viewport.scrollHeight;
    });
  // Scrolling to the end loads the next page, until one fails and offers Retry.
  const retry = picker.getByRole("button", { name: "Retry", exact: true });
  await expect(async () => {
    await toEnd();
    // The query retries a failed page itself before it gives up.
    await expect(retry).toBeVisible({ timeout: 10000 });
  }).toPass();
  recovered = true;
  await retry.click();
  await expect(async () => {
    await toEnd();
    await expect(grid.getByRole("button", { name: "Use reference: Result 149" })).toBeVisible({
      timeout: 1000,
    });
  }).toPass();
  // Only the tiles near the view render.
  await expect(grid.getByRole("button", { name: "Use reference: Result 0" })).toHaveCount(0);
  expect(await grid.getByRole("listitem").count()).toBeLessThan(150);
  // Preview opens the image and its details above the picker.
  // Space on a tile opens it too on touch screens; on desktop it shows the image beside the tile,
  // as hovering Preview does. Choosing stays a tap.
  const tile = grid.getByRole("button", { name: "Use reference: Result 148", exact: true });
  const previewButton = grid
    .getByRole("listitem")
    .filter({
      // A tile is named by its result's title, never its whole prompt.
      has: page.getByRole("button", { name: "Use reference: Result 147", exact: true }),
    })
    .getByRole("button", { name: "Preview", exact: true });
  await previewButton.click();
  const preview = page.getByRole("dialog", { name: "Preview", exact: true });
  await expect(preview).toBeVisible();
  await expect(preview.getByRole("img", { name: fullPrompt, exact: true })).toBeVisible();
  const header = preview.getByRole("group", { name: "Viewer Header", exact: true });
  await expect(header.getByRole("status", { name: "Current Result", exact: true })).toHaveText(
    "148 / 150",
  );
  await expect(header.getByText(/^Reference Model( · |$)/)).toBeVisible();
  await expect(preview.getByRole("group", { name: "Generation Actions" })).toHaveCount(0);
  if (test.info().project.use.isMobile) {
    await preview.locator('[data-zoom-mode="Fit"]').evaluate((node) => {
      const box = node.getBoundingClientRect();
      for (const [type, distance] of [
        ["pointerdown", 0],
        ["pointermove", 150],
        ["pointerup", 150],
      ] as const)
        node.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerType: "touch",
            pointerId: 7,
            isPrimary: true,
            clientX: box.x + box.width / 2,
            clientY: box.y + box.height / 2 - distance,
          }),
        );
    });
    const closeDetails = page.getByRole("button", { name: "Close Details", exact: true });
    await expect(closeDetails).toBeVisible();
    await closeDetails.click();
    await expect(closeDetails).toBeHidden();
    await expect(preview).toBeVisible();
  }
  await preview.getByRole("button", { name: "Close Preview", exact: true }).press("Escape");
  await expect(preview).toBeHidden();
  await expect(picker).toBeVisible();
  await tile.focus();
  await page.keyboard.press("Space");
  if (test.info().project.use.hasTouch) {
    await expect(preview.getByRole("img", { name: "Result 148", exact: true })).toBeVisible();
    // The viewer takes focus a moment after it opens, and Escape only from inside it.
    await expect
      .poll(() => preview.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
  } else {
    const beside = (name: string) =>
      page.locator("[data-peek]").getByRole("img", { name, exact: true });
    await expect(beside("Result 148")).toBeVisible();
    await expect(preview).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(beside("Result 148")).toBeHidden();
    await expect(tile).toBeFocused();
    await page.mouse.move(0, 0);
    // Away from where the click opened the preview, which a resting pointer does not peek from.
    await previewButton.hover({ position: { x: 4, y: 4 } });
    await expect(beside("Result 147")).toBeVisible();
    // Pressing Preview while the image shows opens it full screen.
    await previewButton.click();
    await expect(preview).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
  }
  await expect(picker).toBeVisible();
  await tile.click();
  await expect(
    page.getByRole("button", { name: "Reference 1 · Start", exact: true }),
  ).toBeVisible();
});

test("The first Uploads tile keeps its target through cancellation and failure, then places the upload", async ({
  page,
}) => {
  const state = await setup(page);
  const picker = await openReferenceChoices(page);
  await expect(picker.getByRole("radio", { name: "Liked", exact: true })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "Upload Reference", exact: true })).toHaveCount(
    0,
  );
  await showReferenceStack(page);
  await page.getByRole("button", { name: "Slot 3 · End", exact: true }).click();
  await openReferenceChoices(page);
  await showUploads(page);
  const grid = picker.getByRole("list", { name: "References Choices", exact: true });
  const upload = grid
    .getByRole("listitem")
    .first()
    .getByRole("button", { name: "Upload Reference", exact: true });
  await expect(upload).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await upload.click();
  await (await chooser).setFiles([]);
  expect(state.referenceRequests).toHaveLength(0);
  expect(state.gallery.filter((item) => item.uploaded)).toHaveLength(0);
  let fail = true;
  await page.route("**/api/reference-assets/upload", async (route) => {
    if (fail) await route.fulfill({ status: 503, json: { error: "Fixture upload unavailable" } });
    else await route.fallback();
  });
  const file = { name: "end.png", mimeType: "image/png", buffer: Buffer.from("fixture") };
  await picker.locator('input[type="file"]').setInputFiles(file);
  await expect(page.getByText("Fixture upload unavailable", { exact: true })).toBeVisible();
  await expect(upload).toBeEnabled();
  await expect(page.getByRole("button", { name: "Slot 3 · End", exact: true })).toBeVisible();
  fail = false;
  await picker.locator('input[type="file"]').setInputFiles(file);
  await expect(page.getByRole("button", { name: "Reference 3 · End", exact: true })).toBeVisible();
  // Placing the upload returns to the stack on phones.
  await openReferenceChoices(page);
  await expect(
    grid
      .getByRole("listitem")
      .first()
      .getByRole("button", { name: "Upload Reference", exact: true }),
  ).toBeVisible();
  await expect(
    grid.getByRole("button", { name: "Remove reference: Upload 1", exact: true }),
  ).toBeVisible();
  await pickerTab(page, "References", "Gallery");
  await picker.getByRole("button", { name: "Use reference: Alpha", exact: true }).click();
  await closeReferences(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toEqual([
    { assetId: "asset-alpha", slot: "start" },
    { assetId: "asset-upload", slot: "end" },
  ]);
});

test("A failed gallery pick keeps the chosen phone reference slot for retry", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Phone reference sheet");
  await setup(page);
  const choices = page.getByRole("dialog", { name: "Add References", exact: true });
  await page.getByRole("button", { name: "Choose References", exact: true }).click();
  await expect(choices).toBeVisible();
  await showReferenceStack(page);
  await page.getByRole("button", { name: "Slot 3 · End", exact: true }).click();
  const alpha = choices.getByRole("button", { name: "Use reference: Alpha", exact: true });
  await page.route(
    "**/api/reference-assets/from-gallery",
    (route) => route.fulfill({ status: 503, json: { error: "Fixture reference unavailable" } }),
    { times: 1 },
  );
  await alpha.click();
  await expect(page.getByText("Fixture reference unavailable", { exact: true })).toBeVisible();
  await expect(alpha).toBeEnabled();
  await alpha.click();
  await expect(choices).toBeHidden();
  await expect(page.getByRole("button", { name: "Reference 3 · End", exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Slot 1 · Start · Required", exact: true }),
  ).toBeVisible();
});

test("The phone reference sheet keeps Done above its keyboard while Generate stays put", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Phone reference sheet");
  await setup(page);
  await openReferenceChoices(page);
  const generate = page.getByRole("dialog", { name: "Generate", exact: true });
  const choices = page.getByRole("dialog", { name: "Add References", exact: true });
  const search = choices.getByRole("textbox", { name: "Search Gallery", exact: true });
  await expect(search).not.toBeFocused();
  const originalTop = (await generate.boundingBox())!.y;
  await search.click();
  await expect(search).toBeFocused();
  const bottom = await page.evaluate(() => {
    const height = window.innerHeight - 250;
    const offsetTop = 80;
    Object.defineProperties(window.visualViewport!, {
      height: { get: () => height, configurable: true },
      offsetTop: { get: () => offsetTop, configurable: true },
    });
    window.visualViewport!.dispatchEvent(new Event("resize"));
    return height + offsetTop;
  });
  const done = choices.getByRole("button", { name: "Done", exact: true });
  await expect
    .poll(async () => {
      const box = (await done.boundingBox())!;
      return box.y + box.height;
    })
    .toBeLessThanOrEqual(bottom);
  expect((await generate.boundingBox())!.y).toBeCloseTo(originalTop);
});

test("Virtualised uploads retain their asset IDs and numbering after the leading upload tile", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push(
    ...Array.from({ length: 100 }, (_, index) => ({
      id: `owned-upload-${index}`,
      uploaded: true,
      type: "image",
      status: "done",
      prompt: "",
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    })),
  );
  await create(page);
  const picker = await openReferenceChoices(page);
  await showUploads(page);
  const grid = picker.getByRole("list", { name: "References Choices", exact: true });
  await expect(
    grid
      .getByRole("listitem")
      .first()
      .getByRole("button", { name: "Upload Reference", exact: true }),
  ).toBeVisible();
  const lastUpload = grid.getByRole("button", { name: "Use reference: Upload 100", exact: true });
  await expect(async () => {
    await grid.evaluate((element) => {
      const viewport = element.closest<HTMLElement>(".mantine-ScrollArea-viewport")!;
      viewport.scrollTop = viewport.scrollHeight;
    });
    await expect(lastUpload).toBeInViewport({ timeout: 1000 });
    expect(await grid.getByRole("button", { name: "Upload Reference", exact: true }).count()).toBe(
      0,
    );
    expect(await grid.getByRole("listitem").count()).toBeLessThan(100);
    await lastUpload.click({ timeout: 1000 });
  }).toPass({ timeout: 5000 });
  await expect.poll(() => state.referenceRequests).toEqual([{ galleryItemId: "owned-upload-99" }]);
});

test("Liked narrows the reference choices, and Uploads leaves the Show filters out", async ({
  page,
}) => {
  const state = await setup(page);
  state.gallery.find((item) => item.id === "alpha")!.rating = "liked";
  const picker = await openReferenceChoices(page);
  const choice = (name: string) =>
    picker.getByRole("button", { name: `Use reference: ${name}`, exact: true });
  await expect(choice("Beta")).toBeVisible();
  await picker.getByRole("button", { name: "Filter Gallery", exact: true }).click();
  const filters = page.getByRole("dialog", { name: "Filter Gallery", exact: true });
  const rating = filters.getByRole("radiogroup", { name: "Rating", exact: true });
  await rating.getByText("Liked", { exact: true }).click();
  await expect(rating.getByRole("radio", { name: "Liked", exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(filters).toBeHidden();
  await expect(choice("Beta")).toHaveCount(0);
  await expect(choice("Alpha")).toBeVisible();
  await showUploads(page);
  await picker.getByRole("button", { name: "Filter Uploads", exact: true }).click();
  const uploadFilters = page.getByRole("dialog", { name: "Filter Uploads", exact: true });
  await expect(uploadFilters).toBeVisible();
  await expect(uploadFilters.getByRole("group", { name: "Origin", exact: true })).toHaveCount(0);
});
