import { expect, generate, test, unique, viewer } from "./fixtures";

test("Like and Dislike wait while a new version of the item is made @shared", async ({
  page,
  request,
}) => {
  const [media] = (await generate(request, { prompt: unique("A held windmill") })).results;
  // The fake Radiance finishes at once, so a version still queued is added to the queue's list.
  let held = true;
  await page.route(/\/api\/jobs\?.*status=/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items?: object[] };
    const at = Date.now();
    const version = {
      ...{ createdAt: at, updatedAt: at, groupId: 0, id: 2 ** 31 - 1, kind: "image" },
      ...{ model: "fixture-image", parentId: media, progress: 0, queuePosition: 1 },
      ...{ resultIds: null, retryable: false, status: "queued" },
    };
    await route.fulfill({
      response,
      json: { ...body, items: [...(held ? [version] : []), ...(body.items ?? [])] },
    });
  });
  await page.goto(`/images/${media}`);
  const like = viewer(page).getByRole("button", { name: "Like", exact: true });
  await expect(like).toBeDisabled();
  await viewer(page).getByRole("button", { name: "Change Image Zoom", exact: true }).focus();
  await page.keyboard.press("f");
  await expect(like).toHaveAttribute("aria-pressed", "false");

  // Once the version is no longer queued, the next queue change rereads the list.
  held = false;
  await generate(request, { prompt: unique("A windmill elsewhere") });
  await expect(like).toBeEnabled();
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
});
