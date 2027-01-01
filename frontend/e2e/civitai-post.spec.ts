import type { APIRequestContext, Page } from "@playwright/test";

import { expect, open, test, unique, upload } from "./fixtures";
import { viewerAction, viewerReady } from "./helpers";

// Posting to Civitai, whose account and posts come from routes here, so nothing is sent there.
test.use({ serviceWorkers: "block" });

/** Opens Post to Civitai for a new item with the posts Studio holds of it, and counts the looks at Civitai. */
async function opens(page: Page, request: APIRequestContext, drafted: boolean) {
  const media = await upload(request, `${unique("Posted")}.png`, [70, 120, 160]);
  const draft = {
    id: 41,
    createdAt: Date.now(),
    media: [media],
    state: "draft",
    title: "A posted pier",
    url: "https://civitai.test/posts/41",
  };
  const asked = { lists: 0, looks: 0 };
  let made = drafted;
  await page.route("**/api/plugins/civitai/sync", (route) =>
    route.fulfill({ json: { syncing: false, username: "pier" } }),
  );
  await page.route("**/api/plugins/civitai/posts/check?*", (route) =>
    route.fulfill({ json: { hidden: null, imported: null, references: null } }),
  );
  await page.route("**/api/plugins/civitai/posts", (route) => {
    if (route.request().method() === "POST") {
      made = true;
      return route.fulfill({ json: draft });
    }
    asked.lists++;
    return route.fulfill({ json: { items: made ? [draft] : [] } });
  });
  await page.route("**/api/plugins/civitai/posts/41/refresh", (route) => {
    asked.looks++;
    return route.fulfill({ json: draft });
  });
  await open(page, `/images/${media}`);
  await viewerReady(page);
  await viewerAction(page, "Post to Civitai…");
  const dialog = page.getByRole("dialog", { name: "Post to Civitai", exact: true });
  return { asked, dialog };
}

test("Post to Civitai looks once at a draft already there, then offers to publish it @shared", async ({
  page,
  request,
}) => {
  const { asked, dialog } = await opens(page, request, true);
  await expect.poll(() => asked.looks).toBe(1);
  for (const name of ["Publish", "Post Again", "Delete Draft"])
    await expect(dialog.getByRole("button", { name, exact: true })).toBeEnabled();
  // A look has the posts read again, which must not start another.
  const { lists } = asked;
  await page.waitForTimeout(1000);
  expect(asked).toEqual({ lists, looks: 1 });
  // Each opening looks afresh.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await viewerAction(page, "Post to Civitai…");
  await expect.poll(() => asked.looks).toBe(2);
  await expect(dialog.getByRole("button", { name: "Publish", exact: true })).toBeEnabled();
});

test("Post to Civitai doesn't look at a draft it has just made @shared", async ({
  page,
  request,
}) => {
  const { asked, dialog } = await opens(page, request, false);
  await dialog.getByRole("button", { name: "Make Draft", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Publish", exact: true })).toBeEnabled();
  await page.waitForTimeout(1000);
  expect(asked.looks).toBe(0);
});
