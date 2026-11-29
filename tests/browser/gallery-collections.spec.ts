import { expect, test } from "@playwright/test";

import { fixtures, image, stamp } from "./fixtures";

test("Gallery Collections opens scoped results and restores the searched set after viewing", async ({
  page,
  isMobile,
}) => {
  const state = await fixtures(page);
  state.gallery.push(
    {
      id: "coastal-study",
      type: "image",
      status: "done",
      title: "Evening Jetty",
      url: image,
      thumbnailUrl: image,
      createdAt: stamp,
      chat: { conversationId: "coastal-chat" },
      resultSet: { id: "coastal-set", title: "Coastal Study" },
    },
    {
      id: "other",
      type: "image",
      status: "done",
      title: "City Street",
      url: image,
      createdAt: stamp,
    },
  );
  await page.route("**/api/gallery/collections?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const sets = params.get("group") === "sets";
    const title = sets ? "Coastal Study" : "Coastal Chat";
    const matches = title.toLowerCase().includes(params.get("q")?.toLowerCase() ?? "");
    return route.fulfill({
      json: {
        collections: matches
          ? [{ id: sets ? "coastal-set" : "coastal-chat", title, count: 1, at: null, url: image }]
          : [],
        nextOffset: null,
      },
    });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Gallery View", exact: true }).click();
  await page.getByRole("menuitem", { name: "Collections", exact: true }).click();
  await expect(page.getByRole("link", { name: /Coastal Chat/ })).toBeVisible();
  await page.getByText("Sets", { exact: true }).click();
  if (isMobile) await page.getByRole("button", { name: "Search Collections", exact: true }).click();
  await page.getByRole("textbox", { name: "Search Collections", exact: true }).fill("coast");
  const collection = page.getByRole("link", { name: /Coastal Study/ });
  await collection.click();
  const tile = page.getByRole("button", { name: "Open image: Evening Jetty", exact: true });
  await expect(tile).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open image: City Street", exact: true }),
  ).toHaveCount(0);
  await tile.click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await expect(viewer).toBeVisible();
  await viewer.getByRole("button", { name: "Close Generation", exact: true }).click();
  await page.getByRole("button", { name: "Back to Collections", exact: true }).click();
  await expect(collection).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Search Collections", exact: true })).toHaveValue(
    "coast",
  );
});
