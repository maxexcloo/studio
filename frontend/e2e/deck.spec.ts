import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, generate, open, test, unique, upload } from "./fixtures";

// Dream's cards come from a route: the fake Radiance makes none, and a verdict would change the account.
test.use({ serviceWorkers: "block" });

/** Answers the deck with `count` ready cards of the item, prompted `prompt 1` onwards. */
async function routeCards(
  page: Page,
  api: APIRequestContext,
  id: number,
  kind: string,
  prompt: string,
  count = 1,
) {
  const media = { ...(await (await api.get(`/api/media/${id}`)).json()), kind };
  const card = {
    choices: null,
    createdAt: 1,
    format: "single",
    inputs: {},
    jobs: [{ id: 1, model: "fixture-image", media: [media] }],
    kind,
    members: 1,
    provider: "radiance",
    reason: "",
    source: "explore",
    status: "ready",
  };
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({
      json: {
        cards: Array.from({ length: count }, (_, i) => ({
          ...card,
          id: 9001 + i,
          prompt: `${prompt} ${i + 1}`,
        })),
      },
    }),
  );
}

async function showCard(page: Page, api: APIRequestContext, kind: string, count = 1) {
  const id = await upload(api, `${unique("Swipe")}.png`, [120, 90, 200]);
  await routeCards(page, api, id, kind, "A swiped card", count);
  await open(page, "/dream");
  const face = page.getByRole("button", { name: "Details" }).first();
  await expect(face).toBeVisible();
  // The top card: the one the stack leaves interactive.
  return page.locator("[class*='touch-none'] > :not([inert])").first();
}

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
  ["up likes", 0, -250, "like"],
] as const) {
  test(`A swipe ${way} a card`, async ({ page, request }) => {
    const front = await showCard(page, request, "image");
    const sent = await verdict(page);
    await drag(page, front, dx, dy);
    expect(await sent()).toBe(action);
  });
}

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

test("A swipe down opens the card's details", async ({ page, request }) => {
  const front = await showCard(page, request, "image");
  await drag(page, front, 0, 150);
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
    for (const [id, judge] of [
      [9001, () => drag(page, front, -150, 0)],
      [9002, button("Accept")],
      [9003, () => drag(page, front, 0, -250)],
    ] as const) {
      const sent = page.waitForRequest((each) =>
        each.url().includes(`/api/plugins/dream/cards/${id}/verdict`),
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
  await expect(page.getByRole("button", { name: "Details" })).toContainText("A swiped card");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
});

test("A judged card leaves before Studio answers @shared", async ({ page, request }) => {
  await showCard(page, request, "image");
  // Studio never answers, so only a card that leaves at once passes.
  await page.route("**/api/plugins/dream/cards/9001/verdict", () => {});
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("button", { name: "Details" })).toHaveCount(0);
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
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  // The top card comes first; the one behind it stays rendered.
  const top = page.getByRole("button", { name: "Details" }).first();
  await accept.click();
  await expect(top).toContainText("A swiped card 2");
  await accept.click();
  await expect(page.getByRole("button", { name: "Details" })).toHaveCount(0);
  await undo.click();
  await expect(top).toContainText("A swiped card 2");
  await undo.click();
  await expect(top).toContainText("A swiped card 1");
  await expect(undo).toBeDisabled();
  expect(undone).toEqual(["9002", "9001"]);
});

test("Dream's comparisons wait on their own page and are judged there @shared", async ({
  page,
  request,
}) => {
  const media = await Promise.all(
    [
      [200, 90, 60],
      [60, 90, 200],
    ].map(async (colour) => {
      const id = await upload(request, `${unique("Side")}.png`, colour);
      return (await request.get(`/api/media/${id}`)).json();
    }),
  );
  const comparison = {
    choices: null,
    createdAt: 1,
    format: "pair",
    id: 9100,
    inputs: { sides: [{ label: "Warm" }, { label: "Cool" }] },
    jobs: media.map((m, i) => ({ id: 1 + i, model: "fixture-image", media: [m], status: "done" })),
    kind: "image",
    members: 2,
    prompt: "A compared card",
    provider: "radiance",
    question: "Warm or Cool?",
    reason: "",
    source: "comparison",
    status: "ready",
  };
  await page.route("**/api/plugins/dream/comparisons?*", (route) =>
    route.fulfill({ json: { cards: [comparison] } }),
  );
  const sent = page.waitForRequest(
    (each) =>
      each.method() === "PUT" && each.url().includes("/api/plugins/dream/cards/9100/verdict"),
  );
  await page.route("**/api/plugins/dream/cards/9100/verdict", (route) =>
    route.fulfill({ json: {} }),
  );
  await open(page, "/dream/comparisons");
  await page.getByRole("button", { name: /^Warm or Cool\?/ }).click();
  await expect(page.getByRole("heading", { name: "Warm or Cool?", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Tie", exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ action: "tie" });
  await expect(page).toHaveURL(/\/dream\/comparisons$/);
  await expect(page.getByText("No comparisons waiting.")).toBeVisible();
});

test("A viewer opened from Past pages through its results and closes on Escape @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A past reed");
  const { results } = await generate(request, { prompt, count: 3 });
  await page.route("**/api/plugins/dream/past?*", (route) =>
    route.fulfill({
      json: {
        nextCursor: "",
        results: results.map((mediaId, i) => ({
          choice: "like",
          decidedAt: 1,
          hidden: false,
          key: `past-${i}`,
          kind: "image",
          mediaId,
          prompt: `${prompt} ${i + 1}`,
        })),
        week: { decided: 3, kept: 3, made: 3, reasons: null },
      },
    }),
  );
  // A card for the deck, which must not take Past's place, and the viewer's keys, under the viewer.
  await routeCards(page, request, results[0]!, "image", "A waiting card");
  await open(page, "/dream/past");
  await page.getByRole("button", { name: `${prompt} 1`, exact: true }).click();
  const at = page.getByRole("status", { name: "Current Result", exact: true });
  await expect(at).toHaveText("1 / 3");
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(new RegExp(`/images/${results[1]}\\?`));
  await expect(at).toHaveText("2 / 3");
  await expect(page.getByText("A waiting card")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/dream\/past$/);
});
