import { expect, test } from "@playwright/test";

import {
  closeReferences,
  create,
  fixtures,
  image,
  openNav,
  openReferenceChoices,
  pressGenerate,
  showOnly,
  showUploads,
  stamp,
  videoClip,
  viewerAction,
} from "./fixtures";

const clip = videoClip();
test.skip(!clip, "Video encoder unavailable");

test("A video uploads as a reference, and Recreate runs an upload's suggested prompt as its version", async ({
  page,
  isMobile,
}) => {
  const state = await fixtures(page);
  const uploads: string[] = [];
  await page.route("**/api/reference-assets/upload", (route) => {
    uploads.push(route.request().postDataBuffer()?.toString("latin1") || "");
    return route.fulfill({
      status: 201,
      json: {
        asset: {
          id: "gallery:clip:frame-0",
          source: "upload",
          galleryItemId: "clip",
          name: "clip frame at 0.0 s.png",
          mime: "image/png",
          thumbnailUrl: image,
          width: 160,
          height: 90,
        },
      },
    });
  });
  await create(page);
  const picker = await openReferenceChoices(page);
  await showUploads(page);
  await picker
    .locator('input[type="file"]')
    .setInputFiles({ name: "clip.webm", mimeType: "video/webm", buffer: clip! });
  await expect.poll(() => uploads.length).toBe(1);
  expect(uploads[0]).toContain("Content-Type: video/webm");
  await expect(page.getByRole("img", { name: "Reference 1", exact: true }).first()).toBeVisible();

  state.gallery.push({
    id: "clip",
    uploaded: true,
    type: "video",
    status: "done",
    url: "/test-media/clip.webm",
    thumbnailUrl: image,
    prompt: "",
    suggestedPrompt: "A lighthouse at dusk, waves breaking",
    width: 160,
    height: 90,
    createdAt: stamp,
  });
  await page.route("**/test-media/clip.webm", (route) =>
    route.fulfill({ contentType: "video/webm", body: clip! }),
  );
  const recreated: unknown[] = [];
  await page.route("**/api/gallery/recreate", (route) => {
    recreated.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        ok: true,
        sessionId: "session-recreate",
        jobId: "job-clip",
        prompt: "A lighthouse at dusk, waves breaking",
      },
    });
  });
  if (isMobile) {
    await closeReferences(page);
    const closeGenerate = page.getByRole("button", { name: "Close Generate", exact: true });
    if (await closeGenerate.isVisible()) await closeGenerate.click();
    await openNav(page, "Videos");
  } else {
    await page.goto("/videos");
  }
  await expect(page).toHaveURL(/\/videos/);
  await showOnly(page, "Uploads");
  await page.locator('[data-media-id="clip"]').click();
  // An upload video's Recreate, its only option, opens its suggested prompt.
  await viewerAction(page, "Recreate");
  await expect.poll(() => recreated).toEqual([{ galleryItemId: "clip" }]);
  await expect(page.getByRole("dialog", { name: "Generation", exact: true })).toBeHidden();
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveValue("A lighthouse at dusk, waves breaking");
  // This video model starts from a picture: the clip's first frame.
  await openReferenceChoices(page);
  await showUploads(page);
  await picker
    .locator('input[type="file"]')
    .setInputFiles({ name: "clip.webm", mimeType: "video/webm", buffer: clip! });
  await expect.poll(() => uploads.length).toBe(2);
  // Placing the upload can return phones to the stack by itself.
  await expect(page.getByRole("img", { name: "Reference 1", exact: true }).first()).toBeVisible();
  await closeReferences(page);
  await pressGenerate(page, "Generate Video");
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0]).toMatchObject({
    sessionId: "session-recreate",
    parentJobId: "job-clip",
    parentItemId: "clip",
    input: { kind: "video", prompt: "A lighthouse at dusk, waves breaking" },
  });
});
