import { expect, test } from "@playwright/test";

import { fixtures, image, selectionAction, stamp } from "./fixtures";

test("Gallery Chats and Sets show counts and restore the sorted set after viewing", async ({
  page,
  isMobile,
}) => {
  const state = await fixtures(page);
  const conversation = "af5d4234-ccf1-4f53-aa75-887b82777690";
  const chatPath = `/chat/c/${conversation}`;
  await page.route("https://chat.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Coastal Chat</h1>" }),
  );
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
      chat: { conversationId: conversation },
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
          ? [{ id: sets ? "coastal-set" : conversation, title, count: 1, at: null, url: image }]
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
  const returnToSets = async () => {
    const back = page.getByRole("button", { name: "Back to Sets", exact: true });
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
  await page.getByRole("link", { name: "Coastal Chat", exact: true }).click();
  await expect(page).toHaveURL(chatPath);
  await expect(page.getByTitle("Chat", { exact: true })).toHaveAttribute(
    "src",
    `https://chat.example.test/c/${conversation}?theme=system`,
  );
  await page.goBack();
  const chat = page.getByRole("link", { name: "View Results for Coastal Chat", exact: true });
  await chat.click();
  const tile = page.getByRole("button", { name: "Open image: Evening Jetty", exact: true });
  await expect(tile).toBeVisible();
  await expect(page.getByRole("heading", { name: "Coastal Chat", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Chat", exact: true })).toHaveAttribute(
    "href",
    chatPath,
  );
  if (isMobile) {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: viewport.height });
    await expect(page.getByRole("link", { name: "Back to Chats" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("link", { name: "Open Chat", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await page.setViewportSize(viewport);
  }
  await page.getByRole("link", { name: "Back to Chats" }).click();
  await expect(page).toHaveURL(/\/images\/chats$/);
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
    await expect(page.getByText("1 Set", { exact: true }).first()).toBeVisible();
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
  await returnToSets();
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
