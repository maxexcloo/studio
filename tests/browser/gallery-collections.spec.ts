import { expect, test } from "@playwright/test";

import { fixtures, image, selectionAction, stamp } from "./fixtures";

test("Gallery Chats and Sets show counts and restore the sorted set after viewing", async ({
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
      rating: "liked",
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
    if (!params.has("group")) return route.fulfill({ json: { chats: 7, sets: 4 } });
    const sets = params.get("group") === "sets";
    const title = sets ? "Coastal Study" : "Coastal Chat";
    const matches =
      title.toLowerCase().includes(params.get("q")?.toLowerCase() ?? "") &&
      (!params.has("rating") || params.get("rating") === "liked");
    return route.fulfill({
      json: {
        collections: matches
          ? [{ id: sets ? "coastal-set" : "coastal-chat", title, count: 1, at: null, url: image }]
          : [],
        nextOffset: null,
        total: matches ? 1 : 0,
      },
    });
  });
  await page.goto("/images");
  const view = page.getByRole("button", { name: "Gallery View", exact: true });
  const chats = page.getByRole("menuitem", { name: "Chats", exact: true });
  const sets = page.getByRole("menuitem", { name: "Sets", exact: true });
  const returnTo = async (group: "Chats" | "Sets") => {
    const back = page.getByRole("button", { name: `Back to ${group}`, exact: true });
    const viewport = isMobile && page.viewportSize();
    if (viewport) {
      await page.setViewportSize({ width: 320, height: viewport.height });
      await expect(back).toBeInViewport({ ratio: 1 });
      await expect(
        back.locator("..").getByRole("button", { name: "Search Gallery", exact: true }),
      ).toHaveCount(1);
    }
    await back.click();
    if (viewport) await page.setViewportSize(viewport);
  };
  await view.click();
  await expect(chats.getByText("7", { exact: true })).toBeVisible();
  await expect(sets.getByText("4", { exact: true })).toBeVisible();
  await chats.click();
  await expect(page).toHaveURL(/\/images\/chats$/);
  const chat = page.getByRole("link", { name: /Coastal Chat/ });
  await chat.click();
  const tile = page.getByRole("button", { name: "Open image: Evening Jetty", exact: true });
  await expect(tile).toBeVisible();
  await returnTo("Chats");
  await expect(chat).toBeFocused();
  await view.click();
  await sets.click();
  await expect(page).toHaveURL(/\/images\/sets$/);
  await page.getByRole("button", { name: "Sort Sets", exact: true }).click();
  const sorted = page.waitForRequest(
    (request) =>
      request.url().includes("/api/gallery/collections?") &&
      new URL(request.url()).searchParams.get("sort") === "name",
  );
  await page.getByRole("menuitemradio", { name: "Name A–Z", exact: true }).click();
  await sorted;
  const filters = page.getByRole("button", { name: "Gallery Filters", exact: true });
  if (!isMobile) {
    await expect(page.getByRole("slider", { name: "Tile Size", exact: true })).toBeVisible();
    await expect(page.getByText("1 Image", { exact: true }).first()).toBeVisible();
  }
  await filters.click();
  await page
    .getByRole("radiogroup", { name: "Rating", exact: true })
    .getByText("Liked", { exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  if (isMobile) await page.getByRole("button", { name: "Search Sets", exact: true }).click();
  await page.getByRole("textbox", { name: "Search Sets", exact: true }).fill("coast");
  const collection = page.getByRole("link", { name: /Coastal Study/ });
  await collection.click();
  await expect(tile).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open image: City Street", exact: true }),
  ).toHaveCount(0);
  await tile.click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await expect(viewer).toBeVisible();
  await viewer.getByRole("button", { name: "Close Generation", exact: true }).click();
  await returnTo("Sets");
  await expect(collection).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Search Sets", exact: true })).toHaveValue(
    "coast",
  );

  await collection.click();
  await expect(tile).toBeVisible();
  const restoredFilter = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/gallery" &&
      url.searchParams.get("set") === "coastal-set" &&
      url.searchParams.get("rating") === "liked"
    );
  });
  await page.reload();
  await restoredFilter;
  await expect(tile).toBeVisible();
  const modes = page.getByRole("navigation", { name: "Creative Modes", exact: true });
  const liked = page.getByRole("button", { name: "Remove Liked Filter", exact: true });
  await modes.getByRole("link", { name: "Videos", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
  await expect(liked).toBeVisible();
  await modes.getByRole("link", { name: "Images", exact: true }).click();
  await expect(liked).toBeVisible();
  await expect(tile).toBeVisible();
  await page.getByRole("button", { name: "Back to Sets", exact: true }).click();

  // Chat and set pages remain cached when rating items back in Gallery.
  const before = state.gallery.map(({ rating }) => rating);
  await view.click();
  await page.getByRole("menuitem", { name: "Gallery", exact: true }).click();
  await page.getByRole("button", { name: "Select Items", exact: true }).click();
  for (const name of ["Evening Jetty", "City Street"])
    await page.getByRole("button", { name: `Select image: ${name}`, exact: true }).click();
  await selectionAction(page, "Dislike").click();
  await expect
    .poll(() => state.gallery.map(({ rating }) => rating))
    .toEqual(["disliked", "disliked"]);
  const notice = page.getByRole("status").filter({ hasText: "2 disliked" });
  await notice.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => state.gallery.map(({ rating }) => rating)).toEqual(before);
});
