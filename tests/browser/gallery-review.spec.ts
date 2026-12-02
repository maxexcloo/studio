import { type Page, expect, test } from "@playwright/test";

import { maxSuggestions } from "../../shared/suggestions";
import {
  expandAssistantMenu,
  fixtures,
  image,
  showGalleryView,
  stamp,
  toolbarSearch,
} from "./fixtures";

const result = (id: string, title: string, createdAt = stamp) => ({
  id,
  title,
  type: "image",
  status: "done",
  prompt: title,
  url: image,
  thumbnailUrl: image,
  width: 1024,
  height: 1024,
  createdAt,
});

async function reviewFilters(page: Page, ...filters: [string, string][]) {
  const trigger = page.getByRole("button", { name: "Review Filters", exact: true });
  await trigger.click();
  for (const [label, option] of filters)
    await page
      .getByRole("radiogroup", { name: label, exact: true })
      .getByText(option, { exact: true })
      .click();
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
}

test("Gallery Review keeps the toolbar on one row on a sideways phone", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Touch screens only");
  const state = await fixtures(page);
  state.gallery.push(result("unseen", "Bird at Dawn"), {
    ...result("seen", "Bird at Dusk"),
    viewed: true,
  });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/images/review");
  await expect(page.locator(":root")).toHaveAttribute("data-phone", "sideways");

  const filter = page.getByRole("button", { name: "Review Filters", exact: true });
  const sort = page.getByRole("button", { name: "Sort Review", exact: true });
  const remaining = page.getByRole("status").filter({ hasText: /Left$/ });
  const remove = page.getByRole("button", { name: "Remove Unviewed Filter", exact: true });
  await expect(remaining).toHaveText("1 Left");
  await expect(remove).toBeHidden();
  await expect(sort).toBeInViewport();
  const filterBox = (await filter.boundingBox())!;
  const sortBox = (await sort.boundingBox())!;
  expect(sortBox.y).toBeLessThan(filterBox.y + filterBox.height);
  expect(sortBox.y + sortBox.height).toBeGreaterThan(filterBox.y);

  await filter.tap();
  await remove.tap();
  await expect(remove).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(remaining).toHaveText("2 Left");
});

test("A phone tap opens the tile at once", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Phone touch gesture");
  const state = await fixtures(page);
  state.gallery.push(result("bird", "Amber Bird"));
  await page.goto("/images");
  const tile = page.getByRole("button", { name: "Open image: Amber Bird", exact: true });
  await expect(tile).toBeVisible();
  const box = (await tile.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("dialog", { name: "Generation", exact: true })).toBeVisible();
  await expect.poll(() => state.gallery[0].viewed).toBe(true);
  expect(state.gallery[0].rating).toBeUndefined();
});

test("Returning to Gallery shows what arrived while away, with no jump when it is in view", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push(result("old", "Old Bird"));
  await page.goto("/images");
  const modes = page.getByRole("navigation", { name: "Creative Modes" });
  const images = modes.getByRole("link", { name: "Images", exact: true });
  const videos = modes.getByRole("link", { name: "Videos", exact: true });
  const jump = page.getByRole("button", { name: "Jump to New Results" });
  await expect(page.getByRole("button", { name: "Open image: Old Bird" })).toBeVisible();
  await expect(jump).toBeHidden();
  await videos.click();
  await expect(videos).toHaveAttribute("aria-current", "page");
  state.gallery.unshift(result("new", "New Bird", new Date(Date.now() + 1000).toISOString()));
  await expect(jump).toBeHidden();
  await images.click();
  await expect(page.getByRole("button", { name: "Open image: New Bird" })).toBeInViewport();
  await expect(jump).toBeHidden();
  await showGalleryView(page, "Review");
  await expect(page).toHaveURL(/\/images\/review$/);
  const deck = page.getByRole("region", { name: "Review", exact: true });
  await reviewFilters(page, ["Viewed Status", "All"], ["Date", "New Since Last Visit"]);
  await expect(deck.getByText("New Bird", { exact: true })).toBeVisible();
  await expect(deck.getByText("Old Bird", { exact: true })).toBeHidden();
});

test("Gallery Review accepts without rating, supports Undo and keeps the gallery filter", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push(
    result("first", "Bird in Snow"),
    result("second", "Bird at Sea"),
    result("other", "Summer Harbour"),
    { ...result("liked", "Common Bird", new Date().toISOString()), rating: "liked" },
  );
  await page.goto("/images");
  const search = await toolbarSearch(page);
  await search.fill("Bird");
  await expect(page.getByRole("button", { name: "Open image: Summer Harbour" })).toBeHidden();
  await showGalleryView(page, "Review");
  const deck = page.getByRole("region", { name: "Review", exact: true });
  await expect(deck.getByText("Bird in Snow", { exact: true })).toBeVisible();
  await reviewFilters(page, ["Viewed Status", "All"]);
  const remaining = deck.getByRole("status").filter({ hasText: /Left$/ });
  await expect(remaining).toHaveText("2 Left");
  const first = state.gallery[0];
  const second = state.gallery[1];
  const card = deck.getByRole("group", { name: "Current Gallery Image", exact: true });
  const box = (await card.boundingBox())!;
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + box.width * 0.45, centre.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => first.libraryReviewedAt).toBeDefined();
  expect(first.rating).toBeUndefined();
  await expect(remaining).toHaveText("1 Left");
  await deck.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => first.libraryReviewedAt).toBeUndefined();
  await expect(remaining).toHaveText("2 Left");
  await expect(card.getByText("Bird in Snow", { exact: true })).toBeVisible();
  await deck.getByRole("button", { name: "Accept", exact: true }).click();
  await expect.poll(() => first.libraryReviewedAt).toBeDefined();
  await expect(card.getByText("Bird at Sea", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => second.rating).toBe("disliked");
  await expect(deck.getByText("No unrated results.")).toBeVisible();
  await expect(remaining).toHaveText("0 Left");
  await deck.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => second.rating).toBeUndefined();
  await expect(card.getByText("Bird at Sea", { exact: true })).toBeVisible();
  await deck.getByRole("button", { name: "Super Like", exact: true }).click();
  await expect.poll(() => second.rating).toBe("liked");
  await expect(deck.getByText("No unrated results.")).toBeVisible();
  await expect(remaining).toHaveText("0 Left");
  await reviewFilters(page, ["Rating", "Liked"], ["Date", "Today"]);
  await expect(deck.getByText("Common Bird", { exact: true })).toBeVisible();
  await expect(remaining).toHaveText("1 Left");
  await expect(deck.getByText("Bird in Snow", { exact: true })).toBeHidden();
  await (await toolbarSearch(deck, "Review")).fill("Summer Harbour");
  await expect(deck.getByText("No matches.")).toBeVisible();
  await showGalleryView(page, "Gallery");
  await expect(page).toHaveURL(/\/images$/);
  await expect(deck).toBeHidden();
  await expect(search).toHaveValue("Bird");
});

test("Review fullscreen keeps the media in place between short and long titles", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Phones only");
  const state = await fixtures(page);
  const titles = [
    "Bird",
    "A long-tailed bird crossing a wide frozen lake at dawn beneath a pale sky and distant mountains",
  ];
  state.gallery.push(result("short", titles[0]), result("long", titles[1]));
  await page.goto("/images/review");
  await reviewFilters(page, ["Viewed Status", "All"]);
  const card = page.getByRole("group", { name: "Current Gallery Image", exact: true });
  await card.getByRole("button", { name: "View", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const header = preview.getByRole("group", { name: "Viewer Header", exact: true });
  const shown = (await header.locator("strong").textContent())!;
  const next = titles.find((title) => title !== shown)!;
  // The zoomable picture, not the still that stands in while its code loads.
  const picture = (title: string) =>
    preview
      .getByRole("button", { name: "Change Image Zoom", exact: true })
      .getByRole("img", { name: title, exact: true });
  const mediaBox = async (title: string) => {
    const box = await picture(title).boundingBox();
    return box && [box.x, box.y, box.width, box.height].map(Math.round);
  };
  await expect(picture(shown)).toBeVisible();
  const before = await mediaBox(shown);
  await preview.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(header.locator("strong")).toHaveText(next);
  await expect.poll(() => mediaBox(next)).toEqual(before);
});

test("Gallery and Review filter for Chat, Dream and neither source", async ({ page, isMobile }) => {
  const { gallery } = await fixtures(page);
  gallery.push(
    { ...result("chat", "Chat Bird"), chat: { conversationId: "chat-1" } },
    { ...result("dream", "Dream Bird"), dream: { state: "kept" } },
    result("other", "Other Bird"),
  );
  await page.goto("/images");
  const galleryFilters = page.getByRole("button", { name: "Gallery Filters", exact: true });
  await galleryFilters.click();
  await page
    .getByRole("group", { name: "Origin", exact: true })
    .getByText("Neither", { exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(galleryFilters).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Open image: Other Bird" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open image: Dream Bird" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open image: Chat Bird" })).toHaveCount(0);

  await showGalleryView(page, "Review");
  const card = page.getByRole("group", { name: "Current Gallery Image", exact: true });
  const other = card.getByText("Other Bird", { exact: true });
  await reviewFilters(page, ["Viewed Status", "All"]);
  await expect(other).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(other).toBeHidden();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(other).toBeVisible();
  const reviewFilterTrigger = page.getByRole("button", { name: "Review Filters", exact: true });
  const removeChat = page.getByRole("button", { name: "Remove Chat Filter", exact: true });
  await reviewFilterTrigger.click();
  const origin = page.getByRole("group", { name: "Origin", exact: true });
  await origin.getByText("Neither", { exact: true }).click();
  await origin.getByText("Chat", { exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(card.getByText("Chat Bird", { exact: true })).toBeVisible();
  if (isMobile) {
    await expect(removeChat).toBeHidden();
    await reviewFilterTrigger.click();
  }
  await removeChat.click();
  await expect(removeChat).toBeHidden();
  if (!isMobile) await reviewFilterTrigger.click();
  await origin.getByText("Dream", { exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(card.getByText("Dream Bird", { exact: true })).toBeVisible();
});

test("Gallery Review sorts results and Undo restores a card after changing sort", async ({
  page,
}) => {
  const state = await fixtures(page);
  const newest = result("newest", "Newest Bird", "2026-11-03T00:00:00Z");
  const middle = result("middle", "Middle Bird", "2026-11-02T00:00:00Z");
  const oldest = result("oldest", "Oldest Bird", "2026-11-01T00:00:00Z");
  state.gallery.push(
    {
      ...result("already-seen", "Previously Viewed Bird", "2026-11-04T00:00:00Z"),
      viewed: true,
    },
    newest,
    middle,
    oldest,
  );
  const seeds: string[] = [];
  const viewed: (string | null)[] = [];
  await page.route(/\/api\/gallery\?/, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const order = params.get("sort");
    if (order !== "random" && order !== "variety") return route.fallback();
    seeds.push(params.get("reviewSeed") || "");
    viewed.push(params.get("viewed"));
    const ordered = order === "variety" ? [newest, oldest, middle] : [middle, newest, oldest];
    const results = ordered.filter(({ id }) =>
      state.gallery.some((item) => item.id === id && !item.libraryReviewedAt),
    );
    const index = Number(params.get("cursor") || 0);
    return route.fulfill({
      json: {
        items: results.slice(index, index + 1),
        hasMore: index + 1 < results.length,
        nextCursor: String(index + 1),
        totalApprox: results.length,
      },
    });
  });
  await page.goto("/images/review");
  const deck = page.getByRole("region", { name: "Review", exact: true });
  const card = deck.getByRole("group", { name: "Current Gallery Image", exact: true });
  const sort = deck.getByRole("button", { name: "Sort Review" });
  await expect(card.getByText("Newest Bird", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "View", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Generation", exact: true })).toBeVisible();
  await expect.poll(() => state.gallery.find(({ id }) => id === newest.id)?.viewed).toBe(true);
  expect(state.gallery.find(({ id }) => id === newest.id)?.libraryReviewedAt).toBeUndefined();
  expect(state.gallery.find(({ id }) => id === newest.id)?.rating).toBeUndefined();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Generation", exact: true })).toBeHidden();
  await expect(card.getByText("Newest Bird", { exact: true })).toBeVisible();
  await reviewFilters(page, ["Viewed Status", "Viewed"]);
  await expect(card.getByText("Previously Viewed Bird", { exact: true })).toBeVisible();
  await reviewFilters(page, ["Viewed Status", "Unviewed"]);
  await expect(card.getByText("Middle Bird", { exact: true })).toBeVisible();
  await reviewFilters(page, ["Viewed Status", "All"]);
  await sort.click();
  await page.getByRole("menuitemradio", { name: "Oldest First", exact: true }).click();
  await expect(card.getByText("Oldest Bird", { exact: true })).toBeVisible();
  await deck.getByRole("button", { name: "Accept", exact: true }).click();
  await expect
    .poll(() => state.gallery.find(({ id }) => id === oldest.id)?.libraryReviewedAt)
    .toBeDefined();

  await sort.click();
  await page.getByRole("menuitemradio", { name: "Random", exact: true }).click();
  await expect(card.getByText("Middle Bird", { exact: true })).toBeVisible();
  await expect.poll(() => seeds.length).toBeGreaterThanOrEqual(2);
  expect(seeds[0]).toBeTruthy();
  expect(new Set(seeds).size).toBe(1);
  await deck.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(() => state.gallery.find(({ id }) => id === oldest.id)?.libraryReviewedAt)
    .toBeUndefined();
  await expect(card.getByText("Oldest Bird", { exact: true })).toBeVisible();
  await page.reload();
  await expect(card.getByText("Middle Bird", { exact: true })).toBeVisible();
  expect(viewed.at(-1)).toBeNull();
  await sort.click();
  await expect(page.getByRole("menuitemradio", { name: "Random", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.getByRole("menuitemradio", { name: "Variety", exact: true }).click();
  await expect(card.getByText("Newest Bird", { exact: true })).toBeVisible();
});

test("Gallery Review runs Animate and Report while keeping the source, sort and Undo", async ({
  page,
}) => {
  const state = await fixtures(page);
  const earlier = result("earlier", "Earlier Bird", "2026-11-01T00:00:00Z");
  const source = {
    ...result("source", "Source Bird", "2026-11-02T00:00:00Z"),
    jobId: "source-bird",
    settings: { profileId: "image:test" },
    rating: "liked",
  };
  state.gallery.push(source, earlier);
  await page.route("**/api/suggestions", (route) =>
    route.request().postDataJSON()?.surface === "change"
      ? route.fulfill({
          json: {
            suggestions: [{ action: "recreate", prompt: "An amber bird with clean wings." }],
          },
        })
      : route.fallback(),
  );
  await page.route("**/api/assistant/animate", (route) =>
    route.fulfill({ json: { prompt: "The bird opens its wings.", model: "text:test" } }),
  );
  await page.goto("/images/review");
  const deck = page.getByRole("region", { name: "Review", exact: true });
  await reviewFilters(page, ["Rating", "All"], ["Viewed Status", "All"]);
  await deck.getByRole("button", { name: "Sort Review", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Oldest First", exact: true }).click();
  const card = deck.getByRole("group", { name: "Current Gallery Image", exact: true });
  await expect(card.getByText("Earlier Bird", { exact: true })).toBeVisible();
  await deck.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card.getByText("Source Bird", { exact: true })).toBeVisible();

  const actions = deck.getByRole("group", { name: "Rating Actions", exact: true });
  for (const [index, name] of [
    "Undo",
    "Report",
    "Dislike",
    "Super Like",
    "Accept",
    "Animate",
    "AI",
  ].entries())
    await expect(actions.getByRole("button").nth(index)).toHaveAccessibleName(name);
  await actions.getByRole("button", { name: "Animate", exact: true }).click();
  const animate = page.getByRole("menu", { name: "Animate", exact: true });
  await animate.getByRole("menuitem", { name: "Review Prompt", exact: true }).click();
  await expandAssistantMenu(animate, "Templates");
  await animate.getByRole("menuitem", { name: "Subject Movement", exact: true }).click();
  await animate.getByRole("menuitem", { name: "Living Photo", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Review Prompt", exact: true });
  const prompt = review.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveValue("The bird opens its wings.");
  await prompt.fill("The bird slowly opens its wings.");
  await review.getByRole("button", { name: "Run", exact: true }).click();
  await expect(review).toBeHidden();
  await expect
    .poll(() => state.jobs.at(-1)?.input)
    .toMatchObject({
      kind: "video",
      parentItemId: source.id,
      prompt: "The bird slowly opens its wings.",
      referenceAssets: [{ assetId: "asset-source" }],
    });
  await expect(card.getByText("Source Bird", { exact: true })).toBeVisible();
  expect(source.rating).toBe("liked");

  await actions.getByRole("button", { name: "Report", exact: true }).click();
  await page.getByRole("menuitem", { name: "Artefacts", exact: true }).click();
  await expect
    .poll(() => state.jobs.at(-1)?.input)
    .toMatchObject({
      kind: "image",
      parentItemId: source.id,
      prompt: "An amber bird with clean wings.",
    });
  expect(source.rating).toBe("liked");
  await expect(card.getByText("Source Bird", { exact: true })).toBeVisible();
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card.getByText("Earlier Bird", { exact: true })).toBeVisible();
  await deck.getByRole("button", { name: "Sort Review", exact: true }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Oldest First", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
});

test("Gallery Review loads the next five Suggestions across pages and reuses them @shared", async ({
  page,
}) => {
  const state = await fixtures(page);
  const results = Array.from({ length: 7 }, (_, index) =>
    result(`review-${index}`, `Review Result ${index}`),
  );
  state.gallery.push(...results);
  await page.route(/\/api\/gallery\?/, (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("unrated") !== "1") return route.fallback();
    const offset = Number(params.get("cursor") || 0);
    const end = offset + 2;
    return route.fulfill({
      json: {
        items: results.slice(offset, end),
        hasMore: end < results.length,
        nextCursor: String(end),
        totalApprox: results.length,
      },
    });
  });
  const asked: string[] = [];
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    if (body.surface === "composer") return route.fallback();
    if (body.surface === "change")
      return route.fulfill({ json: { suggestions: [], reason: "No matching change" } });
    asked.push(`${body.itemId}:${body.includeMenus ? "prepared" : body.action || body.surface}`);
    const suggestions = [
      ...Array.from({ length: maxSuggestions - 1 }, (_, index) => ({
        label: `Idea ${index + 1}`,
        request: `try direction ${index + 1}`,
      })),
      { label: "Later Light", request: "change the light" },
    ];
    return route.fulfill({
      json: {
        suggestions,
        ...(body.includeMenus && {
          resultMenus: {
            viewer: suggestions,
            edit: suggestions,
            recreate: suggestions,
            animate: suggestions,
          },
        }),
      },
    });
  });
  await page.goto("/images");
  await showGalleryView(page, "Review");
  const deck = page.getByRole("region", { name: "Review", exact: true });
  const card = deck.getByRole("group", { name: "Current Gallery Image", exact: true });
  await expect(card.getByText("Review Result 0", { exact: true })).toBeVisible();
  const warmed = (count: number, currentCount: number) =>
    results
      .slice(0, count)
      .flatMap(({ id }, index) =>
        (index < currentCount ? ["viewer", "prepared"] : ["viewer"]).map((mode) => `${id}:${mode}`),
      )
      .sort();
  await expect.poll(() => [...asked].sort()).toEqual(warmed(6, 1));
  expect(asked.slice(0, 2)).toEqual(["review-0:viewer", "review-1:viewer"]);
  await deck.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card.getByText("Review Result 1", { exact: true })).toBeVisible();
  await expect.poll(() => [...asked].sort()).toEqual(warmed(7, 2));
  await deck.getByRole("button", { name: "AI", exact: true }).click();
  const menu = page.getByRole("menu", { name: "AI", exact: true });
  const chosen = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/suggestions") && request.postDataJSON().surface === "change",
  );
  await menu.getByRole("menuitem", { name: "Later Light", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Custom Request", exact: true });
  await expect(editor.getByRole("textbox", { name: "Change", exact: true })).toHaveValue(
    "change the light",
  );
  await editor.getByRole("button", { name: "Run", exact: true }).click();
  expect((await chosen).postDataJSON()).toMatchObject({
    itemId: "review-1",
    request: "change the light",
  });
  expect([...asked].sort()).toEqual(warmed(7, 2));
  // Cancelling a dialog a menu opened returns focus to the menu's control.
  const ai = deck.getByRole("button", { name: "AI", exact: true });
  await ai.click();
  await menu.getByRole("menuitem", { name: "Custom…", exact: true }).click();
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(ai).toBeFocused();
});

test("Video Review opened directly leaves for the video gallery", async ({ page }) => {
  const state = await fixtures(page);
  state.gallery.push(result("image", "Still Bird"), {
    ...result("video", "Flying Bird"),
    type: "video",
  });
  await page.goto("/videos/review");
  const deck = page.getByRole("region", { name: "Review", exact: true });
  await expect(deck.getByText("Flying Bird", { exact: true })).toBeVisible();
  await expect(deck.getByText("Still Bird", { exact: true })).toBeHidden();
  // Review leaves through the view menu, as the gallery's other views do.
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  await showGalleryView(page, "Gallery");
  await expect(page).toHaveURL(/\/videos$/);
  await expect(page.getByRole("button", { name: "Open video: Flying Bird" })).toBeVisible();
});
