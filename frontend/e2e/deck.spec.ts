import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique, upload } from "./fixtures";
import { action, closeFilters, openFilters, pickFilter } from "./helpers";
import { showCard } from "./helpers-dream";

// Dream's cards come from a route: the fake Radiance makes none, and a verdict would change the account.
test.use({ serviceWorkers: "block" });

/** Drags the card from its middle by `dx` and `dy`. */
async function drag(page: Page, front: Locator, dx: number, dy: number) {
  const box = (await front.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}

/** The action of the verdict the card gets next. */
async function verdict(page: Page) {
  const sent = page.waitForRequest(
    (each) =>
      each.method() === "PUT" && each.url().includes("/api/plugins/dream/cards/9001/verdict"),
  );
  await page.route("**/api/plugins/dream/cards/9001/verdict", (route) =>
    route.fulfill({ json: {} }),
  );
  return async () => (await sent).postDataJSON().action;
}

for (const kind of ["image", "video"]) {
  test(`A ${kind} card is judged by swiping it @shared`, async ({ page, request }) => {
    const front = await showCard(page, request, kind);
    const action = await verdict(page);
    await drag(page, front, -200, 0);
    expect(await action()).toBe("dislike");
  });
}

for (const [way, dx, dy, action] of [
  ["right accepts", 150, 0, "keep"],
  ["left dislikes", -150, 0, "dislike"],
  ["down likes", 0, 250, "like"],
] as const) {
  test(`A swipe ${way} a card`, async ({ page, request }) => {
    const front = await showCard(page, request, "image");
    const sent = await verdict(page);
    await drag(page, front, dx, dy);
    expect(await sent()).toBe(action);
  });
}

test("A swipe that starts upward and turns sideways judges by where it ends", async ({
  page,
  request,
}) => {
  const front = await showCard(page, request, "image");
  const sent = await verdict(page);
  const box = (await front.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 12, { steps: 3 });
  await page.mouse.move(x - 180, y - 24, { steps: 10 });
  await page.mouse.up();
  expect(await sent()).toBe("dislike");
});

test("A short drag leaves the card in place", async ({ page, request }) => {
  const front = await showCard(page, request, "image");
  let judged = false;
  await page.route("**/api/plugins/dream/cards/9001/verdict", (route) => {
    judged = true;
    return route.fulfill({ json: {} });
  });
  // Past the slop that starts a drag, short of what any flick needs.
  await drag(page, front, 14, 0);
  await expect(front).toHaveCSS("transform", "none");
  await expect(page.getByRole("button", { name: "Details" }).first()).toBeVisible();
  expect(judged).toBe(false);
});

test("A swipe up opens the card's details", async ({ page, request }) => {
  const front = await showCard(page, request, "image");
  await drag(page, front, 0, -150);
  await expect(page.getByRole("dialog", { name: "Details", exact: true })).toBeVisible();
});

test("The badge at a card's top left opens its details @shared", async ({ page, request }) => {
  const front = await showCard(page, request, "image");
  await front.getByRole("button", { name: "New Ideas", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Details", exact: true })).toBeVisible();
});

test.describe("with motion", () => {
  test.use({ reducedMotion: "no-preference" });

  test("Each card after a verdict arrives in place, whether swiped or judged by button", async ({
    page,
    request,
  }) => {
    const front = await showCard(page, request, "image", 4);
    await page.route("**/api/plugins/dream/cards/*/verdict", (route) =>
      route.fulfill({ json: {} }),
    );
    const button = (name: string) => () => page.getByRole("button", { name, exact: true }).click();
    // The deck shuffles its cards, so each verdict is for whichever card is on top.
    for (const judge of [
      () => drag(page, front, -150, 0),
      button("Accept"),
      () => drag(page, front, 0, 250),
    ]) {
      const sent = page.waitForRequest((each) =>
        /\/api\/plugins\/dream\/cards\/\d+\/verdict/.test(each.url()),
      );
      await judge();
      await sent;
      await expect(front).toHaveCSS("opacity", "1");
      await expect(front).toHaveCSS("transform", "none");
    }
  });
});

const verdicts = (page: Page, status = 200) => {
  const sent: unknown[] = [];
  void page.route("**/api/plugins/dream/cards/9001/verdict", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status, json: {} });
  });
  return sent;
};

test("Holding Dislike offers its reasons and does not hide the card @shared", async ({
  page,
  request,
}) => {
  await showCard(page, request, "image");
  const sent = verdicts(page);
  // An open menu hides the page from role queries, so the button is found by its label.
  const dislike = page.locator('button[aria-label="Dislike"]');
  const touch = { button: 0, isPrimary: true, pointerId: 1, pointerType: "touch" };
  await dislike.dispatchEvent("pointerdown", touch);
  await expect(page.getByRole("menu")).toBeVisible();
  await dislike.dispatchEvent("pointerup", touch);
  await dislike.dispatchEvent("click");
  await page.getByRole("menuitem", { name: "Glitch" }).click();
  await expect.poll(() => sent).toEqual([{ action: "dislike", reason: "glitch" }]);
});

test("A refused verdict brings the card back and leaves nothing to undo @shared", async ({
  page,
  request,
}) => {
  await showCard(page, request, "image");
  const sent = verdicts(page, 500);
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  await expect(page.getByText("A swiped card 1")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo", exact: true }).first()).toBeDisabled();
  await expect(page.getByRole("button", { name: "Undo", exact: true }).last()).toBeDisabled();
});

test("The bar keeps its eight actions in order on one row", async ({ page, request }) => {
  await showCard(page, request, "image");
  const buttons = page
    .getByRole("toolbar")
    .filter({ has: page.getByRole("button", { name: "Accept", exact: true }) })
    .getByRole("button");
  await expect
    .poll(() =>
      buttons.evaluateAll((all) => all.map((b) => b.getAttribute("aria-label") ?? b.textContent)),
    )
    .toEqual(["Animate", "Edit", "Recreate", "Upscale", "Undo", "Like", "Dislike", "Accept"]);
  // The verdicts are larger than the tools, so the row is judged by each button's middle.
  const middles = await buttons.evaluateAll((all) =>
    all.map((b) => (b.getBoundingClientRect().top + b.getBoundingClientRect().bottom) / 2),
  );
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(2);
  const edges = await buttons.evaluateAll((all) =>
    all.map((b) => [b.getBoundingClientRect().left, b.getBoundingClientRect().right]),
  );
  for (const [left, right] of edges)
    expect(left >= 0 && right <= page.viewportSize()!.width).toBe(true);
});

test("Upscale's menu queues an upscale, and a refusal's notification can be dismissed @shared", async ({
  page,
  request,
}) => {
  await showCard(page, request, "image");
  let sent: { kind?: string } = {};
  await page.route("**/api/jobs", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 400, json: { error: "Refused" } });
  });
  await page.getByRole("button", { name: "Upscale", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem").first().click();
  const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
  await dismiss.click();
  await expect(dismiss).toBeHidden();
  expect(sent.kind).toBe("upscale");
});

for (const kind of ["image", "video"]) {
  test(`A tap shows a ${kind} result alone, from card to card, and another brings the rest back`, async ({
    page,
    request,
  }) => {
    const front = await showCard(page, request, kind, 2);
    await page.route("**/api/plugins/dream/cards/*/verdict", (route) =>
      route.fulfill({ json: {} }),
    );
    const media = front.locator("img, video").last(),
      badge = front.getByRole("button", { name: "New Ideas", exact: true }),
      // A clip's Animate continues it, so it is named Extend.
      animate = page.getByRole("button", {
        name: kind === "video" ? "Extend" : "Animate",
        exact: true,
      });
    await expect(badge).toBeVisible();
    // The deck shuffles its cards, so the spec reads which one is on top.
    const next = (await front.textContent())!.includes("A swiped card 1") ? 2 : 1;
    await media.click();
    await expect(animate).toBeHidden();
    await expect(badge).toBeHidden();
    await page.keyboard.press("d");
    await expect(front).toContainText(`A swiped card ${next}`);
    await expect(animate).toBeHidden();
    await media.click();
    await expect(animate).toBeVisible();
    await expect(badge).toBeVisible();
  });
}

test("A double tap likes a card without showing it alone", async ({ page, request }) => {
  const front = await showCard(page, request, "image");
  await front.locator("img").last().dblclick();
  await expect(action(page, "Like")).toHaveAttribute("aria-pressed", "true");
  // Longer than a single tap waits.
  await page.waitForTimeout(400);
  await expect(page.getByRole("button", { name: "Animate", exact: true })).toBeVisible();
});

test("A swipe up on the bar opens Details without judging", async ({ page, request }) => {
  await showCard(page, request, "image");
  let judged = false;
  await page.route("**/api/plugins/dream/cards/*/verdict", (route) => {
    judged = true;
    return route.fulfill({ json: {} });
  });
  const box = (await action(page, "Like").boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 120, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByRole("dialog", { name: "Details", exact: true })).toBeVisible();
  expect(judged).toBe(false);
});

test("A judged card leaves before Studio answers @shared", async ({ page, request }) => {
  await showCard(page, request, "image");
  // Studio never answers, so only a card that leaves at once passes.
  await page.route("**/api/plugins/dream/cards/9001/verdict", () => {});
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByText("A swiped card 1")).toHaveCount(0);
});

test("Each Undo brings back one more judged card @shared", async ({ page, request }) => {
  await showCard(page, request, "image", 2);
  const undone: string[] = [];
  await page.route("**/api/plugins/dream/cards/*/verdict", (route) => {
    if (route.request().method() !== "DELETE") return route.fulfill({ json: {} });
    undone.push(route.request().url().split("/").at(-2)!);
    return route.fulfill({ status: 204 });
  });
  const accept = page.getByRole("button", { name: "Accept", exact: true });
  const barUndo = page
    .getByRole("toolbar")
    .filter({ has: accept })
    .getByRole("button", { name: "Undo", exact: true });
  const topUndo = page.getByRole("button", { name: "Undo", exact: true }).first();
  // The top card comes first; the one behind it stays rendered. The deck shuffles its cards, so
  // the spec reads which one is on top.
  const top = page.getByRole("button", { name: "Details" }).first();
  const first = (await top.textContent())!.includes("A swiped card 1") ? 1 : 2;
  const second = 3 - first;
  await accept.click();
  await expect(top).toContainText(`A swiped card ${second}`);
  await accept.click();
  await expect(page.getByText(/A swiped card/)).toHaveCount(0);
  // With every card reviewed the bar goes; Undo stays in the toolbar.
  await expect(accept).toBeHidden();
  await topUndo.click();
  await expect(top).toContainText(`A swiped card ${second}`);
  // Once a card is showing, Undo is also available in the bottom bar.
  await barUndo.click();
  await expect(top).toContainText(`A swiped card ${first}`);
  await expect(topUndo).toBeDisabled();
  await expect(barUndo).toBeDisabled();
  expect(undone).toEqual([`${9000 + second}`, `${9000 + first}`]);
});

/** A gallery item as Discards lists it. */
const discarded = async (request: APIRequestContext, id: number, discard: string) => ({
  ...((await (await request.get(`/api/media/${id}`)).json()) as object),
  discard,
});

/** Answers Discards with `ids`; returns what each of its reads asked for. */
async function discards(page: Page, request: APIRequestContext, ids: number[], reason: string) {
  const asked: URLSearchParams[] = [];
  const items = await Promise.all(ids.map((id) => discarded(request, id, reason)));
  await page.route(/\/api\/media\?.*discards=1/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    asked.push(query);
    // A search finds none of them.
    const found = query.get("q") ? [] : items;
    return route.fulfill({ json: { items: found, total: found.length } });
  });
  // Their filters offer what the gallery's do.
  await page.route(/\/api\/gallery\/filters\?.*discards=1/, (route) => {
    const url = new URL(route.request().url());
    url.searchParams.delete("discards");
    return route.continue({ url: url.toString() });
  });
  return asked;
}

test("Dream's Discards keep a discarded result", async ({ page, request }) => {
  const prompt = unique("A discarded reed");
  const { results } = await generate(request, { prompt, count: 1 });
  // A discard carries the Dislike that made it one.
  const disliked = await request.put(`/api/media/${results[0]}/verdict`, {
    data: { verdict: "hide" },
  });
  expect(disliked.ok()).toBe(true);
  const asked = await discards(page, request, results, "similar");
  const kept: string[] = [];
  await page.route("**/api/plugins/dream/discarded/*/accept", (route) => {
    kept.push(route.request().url().split("/").at(-2)!);
    return route.fulfill({ json: {} });
  });
  await open(page, "/dream-settings/discards");
  // A phone's layer is named by the section its title picks.
  const sheet = page.getByRole("dialog", {
    name: isPhone(page) ? "Discards" : "Dream",
    exact: true,
  });
  // On desktop the toolbar shares Close's row, so no empty row sits over the tiles.
  if (!isPhone(page)) {
    const close = (await sheet.getByRole("button", { name: "Close", exact: true }).boundingBox())!;
    const more = (await sheet
      .getByRole("button", { name: "More", exact: true })
      .first()
      .boundingBox())!;
    expect(Math.abs(more.y + more.height / 2 - close.y - close.height / 2)).toBeLessThan(3);
    expect(more.x + more.width).toBeLessThanOrEqual(close.x);
  }
  await sheet.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveText("AllImagesVideos");
  await page.keyboard.press("Escape");
  // The gallery's own search and filters narrow the list.
  if (isPhone(page)) await sheet.getByRole("button", { name: "Search Discards" }).click();
  const search = sheet.getByRole("textbox", { name: "Search Discards", exact: true });
  await search.fill("heron");
  await expect(sheet.getByText("No Matches", { exact: true })).toBeVisible();
  await search.fill("");
  await expect(sheet.locator(`a[data-id="${results[0]}"]`)).toBeVisible();
  const panel = await openFilters(page);
  await pickFilter(panel, "Rating", "Disliked");
  await expect.poll(() => asked.at(-1)?.get("verdict")).toBe("hide");
  await panel.getByRole("button", { name: "Use Default", exact: true }).click();
  await closeFilters(panel);
  await sheet.getByRole("button", { name: "More", exact: true }).first().click();
  await expect(page.getByRole("menuitem", { name: "Delete All", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  // The gallery's own tile: Accept takes Dislike's place on it, and a phone's is accepted once selected.
  const tile = sheet.locator(`a[data-id="${results[0]}"]`);
  await expect(tile).toBeVisible();
  // One Dream held back itself says why.
  await expect(tile.getByText("Too Similar", { exact: true })).toBeVisible();
  // Among discards a disliked picture shows at full strength; the gallery alone dims one.
  await expect(tile.locator("img")).toHaveCSS("opacity", "1");
  if (isPhone(page)) {
    await sheet.getByRole("button", { name: "Select", exact: true }).click();
    await tile.click();
    const bar = sheet.getByRole("toolbar", { name: "Selection", exact: true });
    await expect(bar).toContainText("1 Selected");
    await bar.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(bar).toBeHidden();
  } else {
    await expect(tile.getByRole("button", { name: "Dislike" })).toHaveCount(0);
    await tile.getByRole("button", { name: "Accept", exact: true }).click();
  }
  await expect.poll(() => kept).toEqual([String(results[0])]);
  // Opened for a closer look, it is accepted from the viewer's bar.
  await tile.click();
  // Accept takes Dislike's place, which keeps a phone's bar on one row.
  const bar = page.getByRole("toolbar");
  await expect(bar.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Dislike", exact: true })).toBeHidden();
  // Nor does its key flip the dislike, which any request before the menu's opening would show.
  let rated = false;
  await page.route(`**/api/media/${results[0]}/verdict`, (route) => {
    rated = true;
    return route.continue();
  });
  await page.keyboard.press("d");
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Dislike", exact: true })).toHaveCount(0);
  expect(rated).toBe(false);
  await expect(page.getByRole("menuitem", { name: "Undo Dislike", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Add to Collection", exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole("menuitem", { name: "Title & Notes…", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Report…", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Delete", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const tops = await bar
    .getByRole("button")
    .evaluateAll((all) => all.map((b) => b.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  await page.getByRole("toolbar").getByRole("button", { name: "Accept", exact: true }).click();
  await expect.poll(() => kept).toEqual([String(results[0]), String(results[0])]);
  await expect(page.getByRole("toolbar").getByRole("button", { name: "Accept" })).toBeHidden();
});

test("Discards stay as the next page of them is read @shared", async ({ page, request }) => {
  const prompt = unique("A paged reed");
  const { results } = await generate(request, { prompt, count: 2 });
  const items = await Promise.all(results.map((id) => discarded(request, id, "similar")));
  // The second page is held until the first one's tile is marked.
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(/\/api\/media\?.*discards=1/, async (route) => {
    const next = new URL(route.request().url()).searchParams.has("cursor");
    if (next) await held;
    await route.fulfill({
      json: { items: [items[next ? 1 : 0]], nextCursor: next ? undefined : "2", total: 2 },
    });
  });
  await open(page, "/dream-settings/discards");
  const tile = (id: number) => page.getByRole("dialog").locator(`a[data-id="${id}"]`);
  await expect(tile(results[0]!)).toBeVisible();
  await tile(results[0]!).evaluate((el) => el.setAttribute("data-kept", ""));
  await expect(page.locator("a[data-kept]")).toBeVisible();
  answer();
  await expect(tile(results[1]!)).toBeVisible();
  await expect(page.locator("a[data-kept]")).toBeVisible();
});

test("A failed suggestions request stays in the card's Animate menu", async ({ page, request }) => {
  await page.route("**/api/plugins/chat/next-steps/*", (route) =>
    route.fulfill({ status: 404, json: { error: "Chat record not found" } }),
  );
  await showCard(page, request, "image");
  await page.getByRole("button", { name: "Animate" }).first().click();
  await expect(page.getByRole("menuitem", { name: "Custom…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Refresh" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Chat record not found" })).toBeHidden();
  await expect(page.getByText("Couldn't load Dream.")).toBeHidden();
});

test("Toggling Original swaps metadata, disables Accept and toggles original rating @shared", async ({
  page,
  request,
}) => {
  const [parentId, childId] = await Promise.all([
    upload(request, `${unique("Original")}.png`, [30, 60, 120]),
    upload(request, `${unique("Edited")}.png`, [120, 60, 30]),
  ]);
  const parent = {
    ...(await (await request.get(`/api/media/${parentId}`)).json()),
    model: "original-model",
    modelName: "Original Model",
    title: "Original Lighthouse",
    verdict: "neutral",
  };
  const child = {
    ...(await (await request.get(`/api/media/${childId}`)).json()),
    model: "fixture-image",
    modelName: "Fixture Image",
    parentId,
    title: "Edited Lighthouse",
  };
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({
      json: {
        cards: [
          {
            choices: null,
            createdAt: 1,
            format: "single",
            id: 9201,
            inputs: {},
            jobs: [{ id: 1, model: "fixture-image", modelName: "Fixture Image", media: [child] }],
            kind: "image",
            members: 1,
            parent,
            prompt: "Edited Lighthouse",
            provider: "radiance",
            reason: "Editing an image you liked",
            source: "change",
            status: "ready",
          },
        ],
        total: 1,
      },
    }),
  );
  let cardJudged = false;
  await page.route("**/api/plugins/dream/cards/*/verdict", (route) => {
    cardJudged = true;
    return route.fulfill({ json: {} });
  });
  const verdicts: string[] = [];
  await page.route(`**/api/media/${parentId}/verdict`, (route) => {
    verdicts.push((route.request().postDataJSON() as { verdict: string }).verdict);
    return route.fulfill({ json: {} });
  });

  await open(page, "/dream");
  const details = page.getByRole("button", { name: "Details" }).first();
  await expect(details).toContainText("Edited Lighthouse");
  await expect(details).toContainText("Fixture Image");
  const accept = page.getByRole("button", { name: "Accept", exact: true });
  await expect(accept).toBeEnabled();

  await page.getByRole("button", { name: "Current", exact: true }).click();
  await expect(details).toContainText("Original Lighthouse");
  await expect(details).toContainText("Original Model");
  await expect(accept).toBeDisabled();

  // Like and Dislike toggle the original item's own verdict without judging the Dream card.
  const like = page.getByRole("button", { name: "Like", exact: true });
  await like.click();
  await expect.poll(() => verdicts).toEqual(["star"]);
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await like.click();
  await expect.poll(() => verdicts).toEqual(["star", "neutral"]);
  expect(cardJudged).toBe(false);
});
