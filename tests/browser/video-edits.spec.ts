import { expect, test } from "@playwright/test";

import { fixtures, stamp, viewerAction } from "./fixtures";
import { readVideoClip } from "./media/video";

test("A video's Edit menu reverses it into a new version", async ({ browserName, page }) => {
  const state = await fixtures(page);
  const { dataUrl } = readVideoClip(browserName);
  state.gallery.push({
    id: "clip",
    jobId: "job-clip",
    type: "video",
    status: "done",
    url: dataUrl,
    prompt: "A rolling wave",
    width: 32,
    height: 18,
    createdAt: stamp,
  });
  const edits: unknown[] = [];
  await page.route("**/api/gallery/video-edit", (route) => {
    edits.push(route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: { ok: true, id: "reversed", jobId: "job-reversed" },
    });
  });
  await page.goto("/videos");
  await page.getByRole("button", { name: "Open video: Rolling Wave", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await expect(viewer.locator("video")).toHaveJSProperty("videoWidth", 32);
  await viewerAction(page, "Edit");
  await page.getByRole("menuitem", { name: "Reverse", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Saved as New Version", exact: true }),
  ).toBeVisible();
  expect(edits).toEqual([{ galleryItemId: "clip", kind: "reverse" }]);
});
