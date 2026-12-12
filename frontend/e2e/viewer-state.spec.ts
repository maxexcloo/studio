import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, open, test, unique } from "./fixtures";
import { action, viewerReady } from "./helpers";

/** Opens a new result in the viewer once its actions show. */
async function view(page: Page, request: APIRequestContext) {
  const [media] = (await generate(request, { prompt: unique("A judged jetty") })).results;
  await open(page, `/images/${media}`);
  await viewerReady(page);
  return media!;
}

test("Like and Dislike show their state at once @shared", async ({ page, request }) => {
  await view(page, request);
  await action(page, "Like").click();
  await expect(action(page, "Unlike")).toBeVisible();
  await action(page, "Dislike").click();
  await expect(action(page, "Undo Dislike")).toBeVisible();
  await expect(action(page, "Like")).toBeVisible();
});

test("Move to Trash leaves the trashed item and Undo restores it @shared", async ({
  page,
  request,
}) => {
  const media = await view(page, request);
  await page.keyboard.press("Delete");
  await expect(page.getByText("Moved to Trash")).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(`/images/${media}$`));
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(async () => (await (await request.get(`/api/media/${media}`)).json()).deletedAt)
    .toBeUndefined();
});
