import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, isPhone, openDetails, test, tile, unique, viewer } from "./fixtures";

const heron = "A heron at dawn";

/** Imports the Redlib stand-in's heron post; Reddit keeps one copy per post and image. */
async function importHeron(api: APIRequestContext) {
  const response = await api.post("/api/plugins/reddit/posts/heron1/import", {
    data: {
      index: 0,
      kind: "image",
      path: "/img/heron1-0.png",
      title: heron,
      author: "heronwatcher",
      subreddit: "birds",
    },
  });
  expect(response.ok()).toBe(true);
}

async function search(page: Page, query: string) {
  if (isPhone(page))
    await page.getByRole("button", { name: "Search Gallery", exact: true }).click();
  await page.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(query);
}

test("A Reddit import names its subreddit on its tile, in the viewer and in Details", async ({
  page,
  request,
}) => {
  await importHeron(request);
  await page.goto("/images");
  await search(page, heron);
  await expect(tile(page, heron)).toHaveAccessibleDescription("Reddit · r/birds");
  await tile(page, heron).click();
  await expect(viewer(page).getByRole("link", { name: "Reddit · r/birds" })).toHaveAttribute(
    "href",
    /heron1/,
  );
  const details = await openDetails(page, heron);
  await expect(details.getByRole("heading", { name: "Origin", exact: true })).toBeVisible();
  await expect(details.getByRole("link", { name: "Open Post", exact: true })).toHaveAttribute(
    "href",
    /heron1/,
  );
});

test("An edit names its action on its tile and the item it was made from in Details", async ({
  page,
  request,
}) => {
  const original = unique("A tin boat");
  const edited = unique("A painted tin boat");
  const [parentId] = (await generate(request, { prompt: original })).results;
  await generate(request, { prompt: edited }, "done", { action: "edit", parentId: parentId! });
  await page.goto("/images");
  await search(page, edited);
  await expect(tile(page, edited)).toHaveAccessibleDescription("Edit");
  await tile(page, edited).click();
  const details = await openDetails(page, edited);
  await expect(details.getByText("Composer", { exact: true })).toBeVisible();
  await expect(
    details.getByRole("link", { name: new RegExp(`^Edit of\\s*${original}$`) }),
  ).toBeVisible();
});

test("The Origin filter lists each origin and narrows the gallery to one @shared", async ({
  page,
  request,
}) => {
  await importHeron(request);
  await page.goto("/images");
  await page.getByRole("button", { name: "Gallery Filters", exact: true }).click();
  const origins = page
    .getByRole("dialog", { name: "Filter", exact: true })
    .getByRole("group", { name: "Origin", exact: true });
  await expect(origins.getByText(/^Composer/)).toBeVisible();
  await origins.getByText(/^Reddit/).click();
  await page.keyboard.press("Escape");
  await expect(tile(page, heron)).toBeVisible();
  await expect(tile(page, "A gum tree at dawn")).toBeHidden();
});
